use core_foundation::{
    base::{CFType, TCFType},
    boolean::CFBoolean,
    dictionary::CFDictionary,
    runloop::{kCFRunLoopCommonModes, CFRunLoop},
    string::CFString,
};
use core_graphics::{
    event::{
        CGEvent, CGEventFlags, CGEventTap, CGEventTapLocation, CGEventTapOptions,
        CGEventTapPlacement, CGEventType, CallbackResult,
    },
    event_source::{CGEventSource, CGEventSourceStateID},
};
use std::{
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
    thread,
    time::Duration,
};
use tokio::sync::mpsc;
const INJECTED_TAG: i64 = 0x4c554d4152555354;
#[derive(Clone, Debug)]
pub struct InputEvent {
    pub keycode: u16,
    pub down: bool,
    pub mouse: bool,
    pub alt: bool,
    pub ctrl: bool,
    pub meta: bool,
    pub shift: bool,
    pub revision: u64,
    pub action: Option<String>,
}
#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn CGEventSourceKeyState(state: i32, key: u16) -> bool;
    fn AXIsProcessTrusted() -> bool;
    fn AXIsProcessTrustedWithOptions(options: *const std::ffi::c_void) -> bool;
}
pub fn trusted(prompt: bool) -> bool {
    unsafe {
        if !prompt {
            return AXIsProcessTrusted();
        }
        let dictionary = CFDictionary::<CFString, CFType>::from_CFType_pairs(&[(
            CFString::new("AXTrustedCheckOptionPrompt"),
            CFBoolean::true_value().as_CFType(),
        )]);
        AXIsProcessTrustedWithOptions(dictionary.as_concrete_TypeRef().cast())
    }
}

pub fn start_monitor(
    sender: mpsc::UnboundedSender<InputEvent>,
    revision: Arc<AtomicU64>,
    running: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    shortcuts: Arc<std::sync::RwLock<Vec<luma_core::shortcuts::Shortcut>>>,
    capture: Arc<AtomicBool>,
    release: Arc<dyn Fn(u16) + Send + Sync>,
) {
    thread::Builder::new()
        .name("luma-input-tap".into())
        .spawn(move || {
            let running_callback = Arc::clone(&running);
            while !trusted(false) {
                if stop.load(Ordering::Acquire) {
                    return;
                }
                thread::sleep(Duration::from_millis(250));
            }
            let latched = std::sync::Mutex::new(std::collections::HashSet::new());
            let tap = CGEventTap::new(
                CGEventTapLocation::Session,
                CGEventTapPlacement::HeadInsertEventTap,
                CGEventTapOptions::Default,
                vec![
                    CGEventType::KeyDown,
                    CGEventType::KeyUp,
                    CGEventType::FlagsChanged,
                    CGEventType::LeftMouseUp,
                    CGEventType::RightMouseUp,
                    CGEventType::OtherMouseUp,
                ],
                move |_, kind, event| {
                    if !matches!(
                        kind,
                        CGEventType::KeyDown
                            | CGEventType::KeyUp
                            | CGEventType::FlagsChanged
                            | CGEventType::LeftMouseUp
                            | CGEventType::RightMouseUp
                            | CGEventType::OtherMouseUp
                    ) {
                        return CallbackResult::Keep;
                    }
                    if event.get_integer_value_field(42) == INJECTED_TAG {
                        return CallbackResult::Keep;
                    }
                    let mouse = matches!(
                        kind,
                        CGEventType::LeftMouseUp
                            | CGEventType::RightMouseUp
                            | CGEventType::OtherMouseUp
                    );
                    let raw = event.get_integer_value_field(9) as u16;
                    let flags = event.get_flags();
                    let bits = flags.bits();
                    let down = if matches!(kind, CGEventType::FlagsChanged) {
                        modifier_mask(raw).is_some_and(|mask| bits & mask != 0)
                    } else {
                        matches!(kind, CGEventType::KeyDown)
                    };
                    // Key release bypasses queued automatic correction work.
                    if !down && !mouse {
                        if let Some(key) = canonical(raw) {
                            release(key)
                        }
                    }
                    // Releasing a key does not move the caret or add text. Invalidating
                    // pending edits on key-up made fast separator corrections race
                    // the very same keystroke's release.
                    let seq = if down || mouse {
                        revision.fetch_add(1, Ordering::AcqRel) + 1
                    } else {
                        revision.load(Ordering::Acquire)
                    };
                    let mut input = InputEvent {
                        keycode: canonical(raw).unwrap_or(10000u16.saturating_add(raw)),
                        down,
                        mouse,
                        alt: flags.contains(CGEventFlags::CGEventFlagAlternate),
                        ctrl: flags.contains(CGEventFlags::CGEventFlagControl),
                        meta: flags.contains(CGEventFlags::CGEventFlagCommand),
                        shift: flags.contains(CGEventFlags::CGEventFlagShift),
                        revision: seq,
                        action: None,
                    };
                    let mut dropped = false;
                    if !mouse && !matches!(kind, CGEventType::FlagsChanged) {
                        let mut keys = latched.lock().unwrap();
                        if keys.contains(&raw) {
                            dropped = true;
                            if !down {
                                keys.remove(&raw);
                            }
                        } else if down && !capture.load(Ordering::Acquire) {
                            let action = shortcuts
                                .try_read()
                                .ok()
                                .and_then(|keys| crate::input::ordinary_action(&keys, &input));
                            if let Some(action) = action {
                                if fast_application().is_some_and(|app| {
                                    !luma_core::game_guard::is_game(&app)
                                        && app.is_secure_field == Some(false)
                                }) {
                                    input.action = Some(action);
                                    keys.insert(raw);
                                    dropped = true;
                                }
                            }
                        }
                    }
                    let _ = sender.send(input);
                    running_callback.store(true, Ordering::Release);
                    if dropped {
                        CallbackResult::Drop
                    } else {
                        CallbackResult::Keep
                    }
                },
            );
            let Ok(tap) = tap else {
                running.store(false, Ordering::Release);
                return;
            };
            let Ok(source) = tap.mach_port().create_runloop_source(0) else {
                return;
            };
            let loop_ = CFRunLoop::get_current();
            loop_.add_source(&source, unsafe { kCFRunLoopCommonModes });
            tap.enable();
            running.store(true, Ordering::Release);
            while !stop.load(Ordering::Acquire) {
                CFRunLoop::run_in_mode(
                    unsafe { core_foundation::runloop::kCFRunLoopDefaultMode },
                    Duration::from_millis(100),
                    true,
                );
                tap.enable();
            }
            running.store(false, Ordering::Release);
        })
        .expect("Start input monitor");
}
pub fn physical_key_down(keycode: u16) -> bool {
    let Some(mac) = mac_key(keycode) else {
        return false;
    };
    unsafe { CGEventSourceKeyState(0, mac) }
}
pub fn post_key(keycode: u16, shift: bool, command: bool) -> Result<(), String> {
    let mac = mac_key(keycode).ok_or("Unsupported physical key")?;
    let source = CGEventSource::new(CGEventSourceStateID::HIDSystemState)
        .map_err(|_| "Keyboard source unavailable")?;
    for down in [true, false] {
        let event = CGEvent::new_keyboard_event(source.clone(), mac, down)
            .map_err(|_| "Keyboard event unavailable")?;
        let mut flags = CGEventFlags::empty();
        if shift {
            flags |= CGEventFlags::CGEventFlagShift
        }
        if command {
            flags |= CGEventFlags::CGEventFlagCommand
        }
        event.set_flags(flags);
        event.set_integer_value_field(42, INJECTED_TAG);
        event.post(CGEventTapLocation::HID);
    }
    Ok(())
}
pub fn modifier_mask(mac: u16) -> Option<u64> {
    match mac {
        54 => Some(0x10),
        55 => Some(0x8),
        56 => Some(0x2),
        58 => Some(0x20),
        59 => Some(0x1),
        60 => Some(0x4),
        61 => Some(0x40),
        62 => Some(0x2000),
        _ => None,
    }
}
const KEYS: &[(u16, u16)] = &[
    (0, 30),
    (1, 31),
    (2, 32),
    (3, 33),
    (4, 35),
    (5, 34),
    (6, 44),
    (7, 45),
    (8, 46),
    (9, 47),
    (11, 48),
    (12, 16),
    (13, 17),
    (14, 18),
    (15, 19),
    (16, 21),
    (17, 20),
    (18, 2),
    (19, 3),
    (20, 4),
    (21, 5),
    (22, 7),
    (23, 6),
    (24, 13),
    (25, 10),
    (26, 8),
    (27, 12),
    (28, 9),
    (29, 11),
    (30, 27),
    (31, 24),
    (32, 22),
    (33, 26),
    (34, 23),
    (35, 25),
    (36, 28),
    (37, 38),
    (38, 36),
    (39, 40),
    (40, 37),
    (41, 39),
    (42, 43),
    (43, 51),
    (44, 53),
    (45, 49),
    (46, 50),
    (47, 52),
    (48, 15),
    (49, 57),
    (50, 41),
    (51, 14),
    (53, 1),
    (54, 3676),
    (55, 3675),
    (56, 42),
    (57, 58),
    (58, 56),
    (59, 29),
    (60, 54),
    (61, 3640),
    (62, 3613),
    (65, 83),
    (67, 55),
    (69, 78),
    (75, 3637),
    (76, 3612),
    (78, 74),
    (81, 3597),
    (82, 82),
    (83, 79),
    (84, 80),
    (85, 81),
    (86, 75),
    (87, 76),
    (88, 77),
    (89, 71),
    (91, 72),
    (92, 73),
    (96, 63),
    (97, 64),
    (98, 65),
    (99, 61),
    (100, 66),
    (101, 67),
    (103, 87),
    (109, 68),
    (111, 88),
    (115, 3655),
    (116, 3657),
    (117, 3667),
    (119, 3663),
    (121, 3665),
    (123, 57419),
    (124, 57421),
    (125, 57424),
    (126, 57416),
];
pub fn canonical(mac: u16) -> Option<u16> {
    KEYS.iter()
        .find(|(key, _)| *key == mac)
        .map(|(_, code)| *code)
}
pub fn mac_key(canonical: u16) -> Option<u16> {
    KEYS.iter()
        .find(|(_, code)| *code == canonical)
        .map(|(key, _)| *key)
}

pub fn microphone_status() -> &'static str {
    use objc2_av_foundation::{AVAuthorizationStatus, AVCaptureDevice, AVMediaTypeAudio};
    unsafe {
        match AVCaptureDevice::authorizationStatusForMediaType(
            AVMediaTypeAudio.expect("Audio media type"),
        ) {
            AVAuthorizationStatus::Authorized => "granted",
            AVAuthorizationStatus::Denied => "denied",
            AVAuthorizationStatus::Restricted => "restricted",
            _ => "not-requested",
        }
    }
}
pub async fn request_microphone() -> Result<bool, String> {
    if microphone_status() == "granted" {
        return Ok(true);
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    let tx = std::sync::Mutex::new(Some(tx));
    {
        let block = block2::RcBlock::new(move |allowed: objc2::runtime::Bool| {
            if let Some(tx) = tx.lock().unwrap().take() {
                let _ = tx.send(allowed.as_bool());
            }
        });
        unsafe {
            objc2_av_foundation::AVCaptureDevice::requestAccessForMediaType_completionHandler(
                objc2_av_foundation::AVMediaTypeAudio.expect("Audio media type"),
                &block,
            );
        }
    }
    rx.await
        .map_err(|_| "Microphone authorization interrupted".into())
}

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXUIElementCreateSystemWide() -> *const std::ffi::c_void;
    fn AXUIElementCopyAttributeValue(
        element: *const std::ffi::c_void,
        attribute: core_foundation::string::CFStringRef,
        value: *mut core_foundation::base::CFTypeRef,
    ) -> i32;
    fn AXUIElementSetAttributeValue(
        element: *const std::ffi::c_void,
        attribute: core_foundation::string::CFStringRef,
        value: core_foundation::base::CFTypeRef,
    ) -> i32;
    fn AXValueGetValue(
        value: core_foundation::base::CFTypeRef,
        kind: i32,
        output: *mut std::ffi::c_void,
    ) -> bool;
}
struct Ax(*const std::ffi::c_void);
impl Drop for Ax {
    fn drop(&mut self) {
        unsafe { core_foundation::base::CFRelease(self.0) }
    }
}
fn attribute(element: *const std::ffi::c_void, name: &str) -> Option<CFType> {
    let mut value = std::ptr::null();
    let status = unsafe {
        AXUIElementCopyAttributeValue(
            element,
            CFString::new(name).as_concrete_TypeRef(),
            &mut value,
        )
    };
    if status != 0 || value.is_null() {
        None
    } else {
        Some(unsafe { CFType::wrap_under_create_rule(value) })
    }
}
fn focused() -> Option<CFType> {
    let system = Ax(unsafe { AXUIElementCreateSystemWide() });
    attribute(system.0, "AXFocusedUIElement")
}
fn cf_text(value: &CFType) -> Option<String> {
    if value.type_of() != CFString::type_id() {
        return None;
    }
    Some(unsafe { CFString::wrap_under_get_rule(value.as_CFTypeRef().cast()) }.to_string())
}
pub fn selected_text() -> Option<String> {
    let field = focused()?;
    cf_text(&attribute(field.as_CFTypeRef(), "AXSelectedText")?)
        .filter(|s| s.chars().count() <= 100_000)
}
pub fn set_selected_text(text: &str) -> bool {
    let Some(field) = focused() else { return false };
    unsafe {
        AXUIElementSetAttributeValue(
            field.as_CFTypeRef(),
            CFString::new("AXSelectedText").as_concrete_TypeRef(),
            CFString::new(text).as_CFTypeRef(),
        ) == 0
    }
}
/// Validate an automatic edit without changing the selection. Chromium can
/// report success for AXSelectedText writes while leaving the old word selected.
/// Replay keys instead, so an AX success code cannot masquerade as an edit.
pub fn validate_recent_edit(count: usize) -> Result<(), String> {
    if !(1..=128).contains(&count) { return Err("Invalid replacement length".into()); }
    let field = focused().ok_or("No focused editable control")?;
    if attribute(field.as_CFTypeRef(), "AXSubrole").as_ref().and_then(cf_text).as_deref()
        == Some("AXSecureTextField") { return Err("Secure control".into()); }
    let role = attribute(field.as_CFTypeRef(), "AXRole").as_ref().and_then(cf_text);
    if !matches!(role.as_deref(), Some("AXTextField" | "AXTextArea" | "AXComboBox")) {
        return Err(format!("Focused control is not editable: {}", role.as_deref().unwrap_or("unknown")));
    }
    let Some(range) = attribute(field.as_CFTypeRef(), "AXSelectedTextRange") else {
        return Ok(()); // Some editable controls support keys but omit AX ranges.
    };
    let mut selected = core_foundation::base::CFRange { location: 0, length: 0 };
    if !unsafe { AXValueGetValue(range.as_CFTypeRef(), 4,
        (&mut selected as *mut core_foundation::base::CFRange).cast()) } { return Err("Caret range unavailable".into()); }
    if selected.length != 0 { return Err("Text is selected".into()); }
    if selected.location < count as isize { return Err("Caret precedes word".into()); }
    Ok(())
}

#[link(name = "Carbon", kind = "framework")]
unsafe extern "C" {
    fn IsSecureEventInputEnabled() -> bool;
}
pub fn fast_application() -> Option<luma_core::game_guard::ApplicationContext> {
    objc2::rc::autoreleasepool(|_| {
        let app = objc2_app_kit::NSWorkspace::sharedWorkspace().frontmostApplication()?;
        Some(luma_core::game_guard::ApplicationContext {
            application_name: app.localizedName().map(|s| s.to_string()),
            application_id: app.bundleIdentifier().map(|s| s.to_string()),
            process_id: Some(app.processIdentifier()),
            bundle_path: app
                .bundleURL()
                .and_then(|url| url.path())
                .map(|s| s.to_string()),
            executable_path: app
                .executableURL()
                .and_then(|url| url.path())
                .map(|s| s.to_string()),
            is_secure_field: Some(unsafe { IsSecureEventInputEnabled() }),
        })
    })
}

pub fn legacy_running() -> bool {
    objc2::rc::autoreleasepool(|_| {
        objc2_app_kit::NSWorkspace::sharedWorkspace()
            .runningApplications()
            .iter()
            .any(|app| {
                app.processIdentifier() != std::process::id() as i32
                    && app
                        .bundleIdentifier()
                        .is_some_and(|id| id.to_string() == "com.curevoicer.desktop")
                    && app
                        .executableURL()
                        .and_then(|url| url.path())
                        .is_some_and(|path| path.to_string().ends_with("/MacOS/Luma"))
            })
    })
}

/// Tagged replay is used for keyboard corrections in every editable control.
/// No intermediate AX selection is created.
pub fn replace_recent_keys(
    count: usize,
    text: &str,
    mut allowed: impl FnMut() -> bool,
) -> Result<(), String> {
    if count == 0 || count > 128 || text.len() > 2048 {
        return Err("Invalid replacement".into());
    }
    for _ in 0..count {
        if !allowed() {
            return Err("Typing or application changed".into());
        }
        post_key(14, false, false)?;
        thread::sleep(Duration::from_millis(1));
    }
    type_unicode(text, &mut allowed)
}
pub fn replace_selected_keys(text: &str, mut allowed: impl FnMut() -> bool) -> Result<(), String> {
    if text.len() > 2048 {
        return Err("Selection is too large for key-event replacement".into());
    }
    type_unicode(text, &mut allowed)
}
fn type_unicode(text: &str, allowed: &mut impl FnMut() -> bool) -> Result<(), String> {
    let source = CGEventSource::new(CGEventSourceStateID::HIDSystemState)
        .map_err(|_| "Keyboard source unavailable")?;
    let units: Vec<u16> = text.encode_utf16().collect();
    for chunk in units.chunks(32) {
        if !allowed() {
            return Err("Typing or application changed".into());
        }
        for down in [true, false] {
            let event = CGEvent::new_keyboard_event(source.clone(), 0, down)
                .map_err(|_| "Keyboard event unavailable")?;
            event.set_flags(CGEventFlags::empty());
            event.set_string_from_utf16_unchecked(chunk);
            event.set_integer_value_field(42, INJECTED_TAG);
            event.post(CGEventTapLocation::HID);
        }
    }
    Ok(())
}
