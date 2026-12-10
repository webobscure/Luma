import ApplicationServices
import AppKit
import Carbon
import CoreGraphics
import Darwin
import Foundation

private enum InputError: LocalizedError {
    case accessibilityPermissionMissing
    case invalidArguments
    case invalidText
    case focusedElementUnavailable
    case accessibilityInsertionFailed(AXError)
    case keyboardLayoutUnavailable(String)
    case activeApplicationChanged

    var errorDescription: String? {
        switch self {
        case .accessibilityPermissionMissing:
            "Luma requires Accessibility permission"
        case .invalidArguments:
            "Expected an input command and base64 encoded UTF-8 text"
        case .invalidText:
            "Input text is not valid base64 encoded UTF-8"
        case .focusedElementUnavailable:
            "The focused text element is unavailable"
        case .accessibilityInsertionFailed(let error):
            "Accessibility insertion failed with code \(error.rawValue)"
        case .keyboardLayoutUnavailable(let layout):
            "The \(layout) keyboard layout is unavailable"
        case .activeApplicationChanged:
            "The active application changed before correction"
        }
    }
}

private let protocolPrefix = "CVINPUT:"

private final class KeyboardInputSourceCache: @unchecked Sendable {
    // The helper reads stdin synchronously on one thread, so accesses are
    // serialized by its protocol loop.
    var values: [String: [TISInputSource]] = [:]
}

private let keyboardInputSourceCache = KeyboardInputSourceCache()

private struct InputRequest: Decodable {
    let id: String
    let type: String
    let targetLayout: String?
    let deletionCount: Int?
    let replacement: String?
    let expectedProcessId: Int32?
    let keycode: Int?
    let text: String?
    let expectedChangeCount: Int?
    let clipboardItems: [[ClipboardFormat]]?
}

private struct ClipboardFormat: Codable {
    let type: String
    let data: String
}
private struct ApplicationChoice: Encodable { let name: String; let ruleId: String }

private struct InputResponse: Encodable {
    let id: String?
    let event: String?
    let layout: String?
    let error: String?
    let errorCode: String?
    var context: ApplicationContext? = nil
    var isKeyDown: Bool? = nil
    var text: String? = nil
    var clipboardChangeCount: Int? = nil
    var clipboardItems: [[ClipboardFormat]]? = nil
    var clipboardRestorable: Bool? = nil
    var applications: [ApplicationChoice]? = nil
    var keymap: [String: [String: [String]]]? = nil

    static func ready() -> InputResponse {
        InputResponse(id: nil, event: "ready", layout: nil, error: nil, errorCode: nil)
    }

    static func success(id: String, layout: String? = nil) -> InputResponse {
        InputResponse(id: id, event: nil, layout: layout, error: nil, errorCode: nil)
    }

    static func keyboardContext(id: String) -> InputResponse {
        var response = success(id: id)
        response.context = captureKeyboardContext()
        return response
    }

    static func failure(id: String?, error: Error) -> InputResponse {
        InputResponse(
            id: id,
            event: nil,
            layout: nil,
            error: error.localizedDescription,
            errorCode: inputErrorCode(error)
        )
    }
}

private func inputErrorCode(_ error: Error) -> String {
    guard let inputError = error as? InputError else { return "UNKNOWN" }
    switch inputError {
    case .accessibilityPermissionMissing:
        return "ACCESSIBILITY_PERMISSION_MISSING"
    case .keyboardLayoutUnavailable:
        return "KEYBOARD_LAYOUT_UNAVAILABLE"
    case .activeApplicationChanged:
        return "ACTIVE_APPLICATION_CHANGED"
    case .invalidArguments, .invalidText:
        return "INVALID_REQUEST"
    case .focusedElementUnavailable, .accessibilityInsertionFailed:
        return "INPUT_OPERATION_FAILED"
    }
}

@main
struct CureVoicerInput {
    static func main() {
        do {
            guard CommandLine.arguments.count >= 2 else { throw InputError.invalidArguments }
            let command = CommandLine.arguments[1]
            if command == "monitor" {
                try monitorGlobalInput()
                return
            }
            if command == "serve" {
                serveRequests()
                return
            }
            // Reading the current input source does not require Accessibility.
            // Keep this command available to the parent Electron process even
            // though the helper has its own macOS trust identity.
            if command == "layout" {
                emitKeyboardLayout()
                return
            }
            if command == "keyboard-context" {
                try emitKeyboardContext()
                return
            }
            // Reading installed input sources needs no Accessibility either.
            if command == "keymap" {
                emitKeymap()
                return
            }
            guard AXIsProcessTrusted() else { throw InputError.accessibilityPermissionMissing }
            if command == "context" {
                try emitContext()
                return
            }
            if command == "replace" {
                guard
                    CommandLine.arguments.count == 4,
                    let count = Int(CommandLine.arguments[2]),
                    (1...128).contains(count),
                    let data = Data(base64Encoded: CommandLine.arguments[3]),
                    let text = String(data: data, encoding: .utf8)
                else { throw InputError.invalidArguments }
                try replaceRecentText(count: count, with: text)
                return
            }
            guard CommandLine.arguments.count == 3 else { throw InputError.invalidArguments }
            if command == "activate" {
                guard let processId = Int32(CommandLine.arguments[2]) else {
                    throw InputError.invalidArguments
                }
                try activateApplication(processId)
                return
            }
            guard
                let data = Data(base64Encoded: CommandLine.arguments[2]),
                let text = String(data: data, encoding: .utf8)
            else { throw InputError.invalidText }

            switch command {
            case "type":
                try typeUnicode(text)
            case "accessibility":
                try insertThroughAccessibility(text)
            default:
                throw InputError.invalidArguments
            }
        } catch {
            fputs("\(error.localizedDescription)\n", stderr)
            exit(EXIT_FAILURE)
        }
    }
}

private final class GlobalInputMonitorContext: @unchecked Sendable {
    var eventTap: CFMachPort?
    let ownProcessId = Int64(getpid())
    let parentProcessId = Int64(getppid())
}

private func monitorGlobalInput() throws {
    let eventMask =
        CGEventMask(1 << CGEventType.keyDown.rawValue) |
        CGEventMask(1 << CGEventType.keyUp.rawValue) |
        CGEventMask(1 << CGEventType.flagsChanged.rawValue) |
        CGEventMask(1 << CGEventType.leftMouseUp.rawValue) |
        CGEventMask(1 << CGEventType.rightMouseUp.rawValue) |
        CGEventMask(1 << CGEventType.otherMouseUp.rawValue)
    let context = GlobalInputMonitorContext()
    let contextPointer = Unmanaged.passUnretained(context).toOpaque()
    guard let eventTap = CGEvent.tapCreate(
        tap: .cgSessionEventTap,
        place: .headInsertEventTap,
        // A passive tap cannot delay or modify system input. Posting corrected
        // keys stays in the parent Luma process that already owns the
        // user-granted Accessibility permission.
        options: .listenOnly,
        eventsOfInterest: eventMask,
        callback: globalInputMonitorCallback,
        userInfo: contextPointer
    ) else {
        throw InputError.accessibilityPermissionMissing
    }
    context.eventTap = eventTap
    guard let runLoopSource = CFMachPortCreateRunLoopSource(nil, eventTap, 0) else {
        throw InputError.focusedElementUnavailable
    }
    emitProtocol(.ready())
    // A full stdout pipe must never delay the event-tap callback. Dropping a
    // diagnostic input event is safer than stalling macOS input delivery.
    let stdoutFlags = fcntl(STDOUT_FILENO, F_GETFL)
    if stdoutFlags >= 0 { _ = fcntl(STDOUT_FILENO, F_SETFL, stdoutFlags | O_NONBLOCK) }
    CFRunLoopAddSource(CFRunLoopGetCurrent(), runLoopSource, .commonModes)
    CGEvent.tapEnable(tap: eventTap, enable: true)
    withExtendedLifetime(context) { CFRunLoopRun() }
}

private let globalInputMonitorCallback: CGEventTapCallBack = {
    _, eventType, event, contextPointer in
    if eventType == .tapDisabledByTimeout || eventType == .tapDisabledByUserInput {
        if let contextPointer {
            let context = Unmanaged<GlobalInputMonitorContext>
                .fromOpaque(contextPointer)
                .takeUnretainedValue()
            if let eventTap = context.eventTap {
                CGEvent.tapEnable(tap: eventTap, enable: true)
            }
        }
        return Unmanaged.passUnretained(event)
    }

    if let contextPointer {
        let context = Unmanaged<GlobalInputMonitorContext>
            .fromOpaque(contextPointer)
            .takeUnretainedValue()
        let sourceProcessId = event.getIntegerValueField(.eventSourceUnixProcessID)
        if
            sourceProcessId == context.ownProcessId ||
            sourceProcessId == context.parentProcessId
        {
            return Unmanaged.passUnretained(event)
        }
    }

    if eventType == .leftMouseUp || eventType == .rightMouseUp || eventType == .otherMouseUp {
        emitGlobalInputEvent(kind: "mouseup", keycode: 0, event: event)
        return Unmanaged.passUnretained(event)
    }

    let kind: String
    let macKeycode = CGKeyCode(event.getIntegerValueField(.keyboardEventKeycode))
    if eventType == .flagsChanged {
        // The tap is head-inserted, so it runs before the system updates its
        // key state. Querying `CGEventSource.keyState` there reports the state
        // *before* this event and turns every modifier press into a release,
        // which silently disables modifier-only shortcuts and hold-to-talk.
        // The event's own device-dependent flag bit is authoritative and also
        // distinguishes the left and right key of a pair.
        if let mask = deviceModifierMask(for: macKeycode) {
            kind = (event.flags.rawValue & mask) != 0 ? "keydown" : "keyup"
        } else {
            kind = CGEventSource.keyState(.combinedSessionState, key: macKeycode)
                ? "keydown"
                : "keyup"
        }
    } else {
        kind = eventType == .keyDown ? "keydown" : "keyup"
    }
    guard let keycode = canonicalKeycode(for: macKeycode) else {
        emitGlobalInputEvent(kind: kind, keycode: 100_000 + Int(macKeycode), event: event)
        return Unmanaged.passUnretained(event)
    }
    emitGlobalInputEvent(kind: kind, keycode: keycode, event: event)
    return Unmanaged.passUnretained(event)
}

private func emitGlobalInputEvent(kind: String, keycode: Int, event: CGEvent) {
    let flags = event.flags
    let json = "\(protocolPrefix){\"event\":\"\(kind)\",\"keycode\":\(keycode)," +
        "\"altKey\":\(flags.contains(.maskAlternate))," +
        "\"ctrlKey\":\(flags.contains(.maskControl))," +
        "\"metaKey\":\(flags.contains(.maskCommand))," +
        "\"shiftKey\":\(flags.contains(.maskShift))}\n"
    json.withCString { pointer in
        _ = Darwin.write(STDOUT_FILENO, pointer, strlen(pointer))
    }
}

/**
 * Device-dependent modifier bits from `IOKit/hidsystem/IOLLEvent.h`. Unlike the
 * shared `.maskShift`/`.maskAlternate` flags these identify the individual
 * physical key, so a chord such as Shift+Option reports each side correctly.
 */
private func deviceModifierMask(for keycode: CGKeyCode) -> UInt64? {
    switch keycode {
    case 54: return 0x0010 // right command
    case 55: return 0x0008 // left command
    case 56: return 0x0002 // left shift
    case 58: return 0x0020 // left option
    case 59: return 0x0001 // left control
    case 60: return 0x0004 // right shift
    case 61: return 0x0040 // right option
    case 62: return 0x2000 // right control
    default: return nil
    }
}

private func canonicalKeycode(for keycode: CGKeyCode) -> Int? {
    let keycodes: [CGKeyCode: Int] = [
        0: 30, 1: 31, 2: 32, 3: 33, 4: 35, 5: 34, 6: 44, 7: 45,
        8: 46, 9: 47, 11: 48, 12: 16, 13: 17, 14: 18, 15: 19, 16: 21,
        17: 20, 18: 2, 19: 3, 20: 4, 21: 5, 22: 7, 23: 6, 24: 13,
        25: 10, 26: 8, 27: 12, 28: 9, 29: 11, 30: 27, 31: 24,
        32: 22, 33: 26, 34: 23, 35: 25, 36: 28, 37: 38, 38: 36,
        39: 40, 40: 37, 41: 39, 42: 43, 43: 51, 44: 53, 45: 49,
        46: 50, 47: 52, 48: 15, 49: 57, 50: 41, 51: 14, 53: 1,
        54: 3676, 55: 3675, 56: 42, 57: 58, 58: 56, 59: 29, 60: 54,
        61: 3640, 62: 3613, 97: 64, 98: 65, 100: 66, 101: 67,
        103: 87, 109: 68, 111: 88
    ]
    return keycodes[keycode]
}

private func emitKeyboardLayout() {
    print(currentKeyboardLayout())
}

/// The virtual keycodes that carry a letter on a standard keyboard, paired with
/// the canonical keycode the rest of the app speaks.
private let letterVirtualKeycodes: [CGKeyCode] = [
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16, 17, 31, 32, 33, 34,
    35, 37, 38, 39, 40, 41, 42, 43, 45, 46, 47
]

/// Character a key produces under one input source, or nil when it produces
/// none. Dead keys are skipped: they emit nothing on their own.
private func character(for keycode: CGKeyCode, source: TISInputSource, shift: Bool) -> String? {
    guard let layoutPointer = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else {
        return nil
    }
    let layoutData = Unmanaged<CFData>.fromOpaque(layoutPointer).takeUnretainedValue() as Data
    var deadKeyState: UInt32 = 0
    var length = 0
    var characters = [UniChar](repeating: 0, count: 8)
    let modifiers: UInt32 = shift ? UInt32(shiftKey >> 8) : 0
    let status = layoutData.withUnsafeBytes { buffer -> OSStatus in
        guard let base = buffer.baseAddress else { return -1 }
        return UCKeyTranslate(
            base.assumingMemoryBound(to: UCKeyboardLayout.self),
            UInt16(keycode),
            UInt16(kUCKeyActionDown),
            modifiers,
            UInt32(LMGetKbdType()),
            OptionBits(kUCKeyTranslateNoDeadKeysBit),
            &deadKeyState,
            characters.count,
            &length,
            &characters
        )
    }
    guard status == noErr, length > 0 else { return nil }
    return String(utf16CodeUnits: characters, count: length)
}

/// Emits the real key-to-character table for the user's installed Russian and
/// English input sources.
///
/// The app otherwise assumes a US layout paired with ЙЦУКЕН. Anyone on
/// Russian — PC, ABC-QWERTZ, Dvorak or a non-US Latin layout types keys that
/// produce different letters, and every conversion built from the assumed
/// table would be wrong. `UCKeyTranslate` reports what the keys actually do.
private func currentKeymap() -> [String: [String: [String]]] {
    var result: [String: [String: [String]]] = [:]
    for layout in ["en", "ru"] {
        guard let source = keyboardInputSources(for: layout).first else { continue }
        var table: [String: [String]] = [:]
        for virtualKeycode in letterVirtualKeycodes {
            guard
                let canonical = canonicalKeycode(for: virtualKeycode),
                let plain = character(for: virtualKeycode, source: source, shift: false)
            else { continue }
            let shifted = character(for: virtualKeycode, source: source, shift: true) ?? plain
            table[String(canonical)] = [plain, shifted]
        }
        if !table.isEmpty { result[layout] = table }
    }
    return result
}

private func emitKeymap() {
    guard
        let data = try? JSONSerialization.data(withJSONObject: currentKeymap()),
        let output = String(data: data, encoding: .utf8)
    else { return }
    print(output)
}

private func serveRequests() {
    // Resolve potentially expensive Carbon input-source lists during the
    // background prewarm rather than on the user's first shortcut.
    _ = keyboardInputSources(for: "en")
    _ = keyboardInputSources(for: "ru")
    emitProtocol(.ready())
    while let line = readLine() {
        guard let data = line.data(using: .utf8) else { continue }
        do {
            let request = try JSONDecoder().decode(InputRequest.self, from: data)
            switch request.type {
            case "key-state":
                guard let keycode = request.keycode, let macKey = holdVirtualKeycode(keycode) else { throw InputError.invalidArguments }
                var response = InputResponse.success(id: request.id)
                response.isKeyDown = CGEventSource.keyState(.combinedSessionState, key: macKey)
                emitProtocol(response)
            case "clipboard-text", "clipboard-snapshot":
                emitProtocol(clipboardResponse(id: request.id, snapshot: request.type == "clipboard-snapshot"))
            case "clipboard-write":
                let pasteboard = NSPasteboard.general
                if let expected = request.expectedChangeCount, pasteboard.changeCount != expected { throw InputError.activeApplicationChanged }
                guard let text = request.text, text.utf8.count <= 400_000 else { throw InputError.invalidText }
                pasteboard.clearContents()
                pasteboard.setString(text, forType: .string)
                emitProtocol(clipboardResponse(id: request.id, snapshot: false, includeText: false))
            case "clipboard-restore":
                let pasteboard = NSPasteboard.general
                guard let expected = request.expectedChangeCount, let items = request.clipboardItems else { throw InputError.invalidArguments }
                if pasteboard.changeCount == expected {
                    let restored = items.map { formats in
                        let item = NSPasteboardItem()
                        for format in formats {
                            if let data = Data(base64Encoded: format.data) { item.setData(data, forType: NSPasteboard.PasteboardType(format.type)) }
                        }
                        return item
                    }
                    pasteboard.clearContents()
                    if !restored.isEmpty { pasteboard.writeObjects(restored) }
                }
                emitProtocol(clipboardResponse(id: request.id, snapshot: false, includeText: false))
            case "activate":
                guard let pid = request.expectedProcessId, let application = NSRunningApplication(processIdentifier: pid) else { throw InputError.activeApplicationChanged }
                application.activate(options: [])
                emitProtocol(.success(id: request.id))
            case "applications":
                var response = InputResponse.success(id: request.id)
                response.applications = installedApplications()
                emitProtocol(response)
            case "keyboard-context":
                emitProtocol(.keyboardContext(id: request.id))
            case "keymap":
                var response = InputResponse.success(id: request.id)
                response.keymap = currentKeymap()
                emitProtocol(response)
            case "layout":
                emitProtocol(.success(id: request.id, layout: currentKeyboardLayout()))
            case "ensure-layout":
                guard let targetLayout = request.targetLayout else {
                    throw InputError.invalidArguments
                }
                try validateExpectedApplication(request.expectedProcessId)
                try ensureKeyboardLayout(targetLayout)
                emitProtocol(.success(id: request.id, layout: currentKeyboardLayout()))
            case "toggle-layout":
                try validateExpectedApplication(request.expectedProcessId)
                let currentLayout = currentKeyboardLayout()
                guard currentLayout == "en" || currentLayout == "ru" else {
                    throw InputError.keyboardLayoutUnavailable("Russian or English")
                }
                let targetLayout = currentLayout == "en" ? "ru" : "en"
                try selectKeyboardLayout(targetLayout, waitForActivation: true)
                emitProtocol(.success(id: request.id, layout: currentKeyboardLayout()))
            case "correct":
                guard
                    AXIsProcessTrusted(),
                    let targetLayout = request.targetLayout,
                    let deletionCount = request.deletionCount,
                    (1...128).contains(deletionCount),
                    let replacement = request.replacement,
                    !replacement.isEmpty,
                    replacement.utf8.count <= 2_048
                else {
                    if !AXIsProcessTrusted() { throw InputError.accessibilityPermissionMissing }
                    throw InputError.invalidArguments
                }
                if
                    let expectedProcessId = request.expectedProcessId,
                    NSWorkspace.shared.frontmostApplication?.processIdentifier != expectedProcessId
                {
                    throw InputError.activeApplicationChanged
                }
                // Unicode replacement does not depend on the active input
                // source. Replace first so a field that rejects synthetic
                // input can never leave the user with changed layout but the
                // original mistyped word still visible.
                if !replaceRecentTextThroughAccessibility(
                    count: deletionCount,
                    with: replacement
                ) {
                    // postToPid is ignored by a number of Chromium/Electron
                    // editors. The frontmost PID was verified above, so the
                    // HID event tap is both reliable and scoped to the field
                    // that currently owns keyboard focus.
                    try replaceRecentText(
                        count: deletionCount,
                        with: replacement,
                        processId: nil
                    )
                }
                if
                    let expectedProcessId = request.expectedProcessId,
                    NSWorkspace.shared.frontmostApplication?.processIdentifier != expectedProcessId
                {
                    throw InputError.activeApplicationChanged
                }
                try validateExpectedApplication(request.expectedProcessId)
                try ensureKeyboardLayout(targetLayout)
                emitProtocol(.success(id: request.id, layout: currentKeyboardLayout()))
            default:
                throw InputError.invalidArguments
            }
        } catch {
            let requestId = try? JSONDecoder().decode(InputRequest.self, from: data).id
            emitProtocol(.failure(id: requestId, error: error))
        }
    }
}

private func holdVirtualKeycode(_ canonical: Int) -> CGKeyCode? {
    let keys: [Int: CGKeyCode] = [29:59, 3613:62, 56:58, 3640:61, 3675:55, 3676:54, 42:56, 54:60, 64:97, 65:98, 66:100, 67:101, 68:109, 87:103, 88:111]
    return keys[canonical]
}

private func validateExpectedApplication(_ expected: Int32?) throws {
    guard let expected else { return }
    let context = captureKeyboardContext()
    guard context.processId == expected, !context.isSecureField else { throw InputError.activeApplicationChanged }
    let identifier = (context.applicationId ?? "").lowercased()
    for prefix in ["com.notproton.launcher.", "com.notproton.game."] {
        if identifier.hasPrefix(prefix) {
            let suffix = identifier.dropFirst(prefix.count)
            if !suffix.isEmpty && suffix.allSatisfy({ $0.isNumber }) { throw InputError.activeApplicationChanged }
        }
    }
    for value in [context.bundlePath, context.executablePath].compactMap({ $0 }) {
        let path = value.lowercased().replacingOccurrences(of: "\\", with: "/")
        if path.contains("/notproton/launchers/") || path.contains("/notproton/runners/") || path.contains("/steamapps/common/") { throw InputError.activeApplicationChanged }
    }
}

private func clipboardResponse(id: String, snapshot: Bool, includeText: Bool = true) -> InputResponse {
    let pasteboard = NSPasteboard.general
    var response = InputResponse.success(id: id)
    response.clipboardChangeCount = pasteboard.changeCount
    if includeText && !snapshot, let text = pasteboard.string(forType: .string), text.utf8.count <= 20_000 { response.text = text }
    if snapshot {
        var total = 0
        var result: [[ClipboardFormat]] = []
        for item in pasteboard.pasteboardItems ?? [] {
            var formats: [ClipboardFormat] = []
            for type in item.types {
                guard let data = item.data(forType: type) else { continue }
                total += data.count
                if total > 128_000 { response.clipboardRestorable = false; return response }
                formats.append(ClipboardFormat(type: type.rawValue, data: data.base64EncodedString()))
            }
            result.append(formats)
        }
        response.clipboardRestorable = true
        response.clipboardItems = result
    }
    return response
}

private func installedApplications() -> [ApplicationChoice] {
    let roots = ["/Applications", "/System/Applications", FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications").path]
    var choices: [String: ApplicationChoice] = [:]
    for root in roots {
        guard let enumerator = FileManager.default.enumerator(at: URL(fileURLWithPath: root), includingPropertiesForKeys: [.isDirectoryKey], options: [.skipsHiddenFiles]) else { continue }
        for case let url as URL in enumerator {
            if url.pathExtension.lowercased() == "app" {
                enumerator.skipDescendants()
                let bundle = Bundle(url: url)
                let name = (bundle?.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String) ?? url.deletingPathExtension().lastPathComponent
                let identifier = bundle?.bundleIdentifier ?? name
                choices[identifier.lowercased()] = ApplicationChoice(name: name, ruleId: identifier)
            } else if url.pathComponents.count > URL(fileURLWithPath: root).pathComponents.count + 2 { enumerator.skipDescendants() }
        }
    }
    return choices.values.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
}

private func emitProtocol(_ response: InputResponse) {
    do {
        let data = try JSONEncoder().encode(response)
        guard let json = String(data: data, encoding: .utf8) else { return }
        print(protocolPrefix + json)
        fflush(stdout)
    } catch {
        fputs("Failed to encode input response: \(error)\n", stderr)
    }
}

/**
 * Carbon refreshes its cached "current input source" only while the process
 * pumps its run loop, and `serve` blocks on stdin between requests. Without
 * this drain the helper keeps reporting whichever layout was active when it
 * started, so every layout decision is made against stale state.
 */
private func drainPendingInputSourceNotifications() {
    // Bounded: only already-signalled sources are handled, never a wait.
    for _ in 0..<32 {
        if CFRunLoopRunInMode(.defaultMode, 0, true) != .handledSource { return }
    }
}

private func currentKeyboardLayout() -> String {
    drainPendingInputSourceNotifications()
    guard let source = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue() else {
        return "unknown"
    }
    return keyboardLayout(for: source)
}

private func keyboardLayout(for source: TISInputSource) -> String {
    guard let pointer = TISGetInputSourceProperty(source, kTISPropertyInputSourceID) else {
        return "unknown"
    }
    let identifier = Unmanaged<CFString>.fromOpaque(pointer).takeUnretainedValue() as String
    if identifier.localizedCaseInsensitiveContains("Russian") {
        return "ru"
    }
    if let languagesPointer = TISGetInputSourceProperty(source, kTISPropertyInputSourceLanguages) {
        let languages = Unmanaged<CFArray>.fromOpaque(languagesPointer)
            .takeUnretainedValue() as? [String] ?? []
        if languages.contains(where: { $0.lowercased().hasPrefix("ru") }) {
            return "ru"
        }
        if languages.contains(where: { $0.lowercased().hasPrefix("en") }) {
            return "en"
        }
    }
    if
        identifier.localizedCaseInsensitiveContains("US") ||
        identifier.localizedCaseInsensitiveContains("ABC") ||
        identifier.localizedCaseInsensitiveContains("British")
    {
        return "en"
    }
    return "unknown"
}

private func ensureKeyboardLayout(_ targetLayout: String) throws {
    guard targetLayout == "en" || targetLayout == "ru" else {
        throw InputError.invalidArguments
    }
    if currentKeyboardLayout() == targetLayout { return }
    try selectKeyboardLayout(targetLayout, waitForActivation: true)
}

private func selectKeyboardLayout(
    _ targetLayout: String,
    waitForActivation: Bool
) throws {
    for targetSource in keyboardInputSources(for: targetLayout) {
        guard TISSelectInputSource(targetSource) == noErr else { continue }
        if !waitForActivation { return }
        for _ in 0..<60 {
            if currentKeyboardLayout() == targetLayout { return }
            usleep(1_000)
        }
    }
    throw InputError.keyboardLayoutUnavailable(targetLayout)
}

private func keyboardInputSources(for targetLayout: String) -> [TISInputSource] {
    if let cached = keyboardInputSourceCache.values[targetLayout] { return cached }
    var matches: [TISInputSource] = []
    var identifiers = Set<String>()
    for includeAllInstalled in [false, true] {
        guard let sources = TISCreateInputSourceList(nil, includeAllInstalled)?
            .takeRetainedValue() as? [TISInputSource] else { continue }
        for source in sources where
            isSelectableKeyboardInputSource(source) &&
            keyboardLayout(for: source) == targetLayout
        {
            let identifier = inputSourceIdentifier(source)
            if identifiers.insert(identifier).inserted {
                matches.append(source)
            }
        }
        // Enabled sources are preferred and avoid enumerating the much larger
        // catalog of every installed macOS keyboard when a match already exists.
        if !matches.isEmpty { break }
    }
    let language = targetLayout == "ru" ? "ru" : "en"
    if let languageSource = TISCopyInputSourceForLanguage(language as CFString)?
        .takeRetainedValue(),
        isSelectableKeyboardInputSource(languageSource),
        keyboardLayout(for: languageSource) == targetLayout
    {
        let identifier = inputSourceIdentifier(languageSource)
        if identifiers.insert(identifier).inserted {
            matches.append(languageSource)
        }
    }
    // Never cache an empty result. Carbon can report no selectable sources when
    // the helper is spawned very early in the parent's launch, and caching that
    // would make every later layout request fail for the lifetime of the
    // process. Re-resolving on the next request costs one enumeration.
    if !matches.isEmpty {
        keyboardInputSourceCache.values[targetLayout] = matches
    }
    return matches
}

private func isSelectableKeyboardInputSource(_ source: TISInputSource) -> Bool {
    guard
        let categoryPointer = TISGetInputSourceProperty(
            source,
            kTISPropertyInputSourceCategory
        ),
        let selectablePointer = TISGetInputSourceProperty(
            source,
            kTISPropertyInputSourceIsSelectCapable
        ),
        let enabledPointer = TISGetInputSourceProperty(
            source,
            kTISPropertyInputSourceIsEnabled
        )
    else { return false }
    let category = Unmanaged<CFString>.fromOpaque(categoryPointer)
        .takeUnretainedValue()
    let selectable = Unmanaged<CFBoolean>.fromOpaque(selectablePointer)
        .takeUnretainedValue()
    let enabled = Unmanaged<CFBoolean>.fromOpaque(enabledPointer)
        .takeUnretainedValue()
    return category == kTISCategoryKeyboardInputSource &&
        CFBooleanGetValue(selectable) &&
        CFBooleanGetValue(enabled)
}

private func inputSourceIdentifier(_ source: TISInputSource) -> String {
    guard let pointer = TISGetInputSourceProperty(source, kTISPropertyInputSourceID) else {
        return "unknown-\(ObjectIdentifier(source))"
    }
    return Unmanaged<CFString>.fromOpaque(pointer).takeUnretainedValue() as String
}

private func activateApplication(_ processId: Int32) throws {
    guard let application = NSRunningApplication(processIdentifier: processId) else {
        throw InputError.focusedElementUnavailable
    }
    if !application.activate() {
        throw InputError.focusedElementUnavailable
    }
}

private struct ApplicationContext: Encodable {
    let applicationName: String?
    let applicationId: String?
    let processId: Int32?
    let windowTitle: String?
    // `localizedName` is the short name macOS shows in the menu bar ("Code"),
    // while users recognise the bundle they installed ("Visual Studio Code").
    // The bundle path carries the second name so exception rules can match
    // either. It is an application path, never a document or user content.
    let bundlePath: String?
    let executablePath: String?
    let isSecureField: Bool
}

private func captureKeyboardContext() -> ApplicationContext {
    // `serve` waits on stdin, so deliver pending workspace/input-source
    // notifications before reading the current foreground application.
    drainPendingInputSourceNotifications()
    let application = NSWorkspace.shared.frontmostApplication
    return ApplicationContext(
        applicationName: application?.localizedName,
        applicationId: application?.bundleIdentifier,
        processId: application?.processIdentifier,
        windowTitle: nil,
        bundlePath: application?.bundleURL?.path,
        executablePath: application?.executableURL?.path,
        isSecureField: IsSecureEventInputEnabled()
    )
}

private func emitKeyboardContext() throws {
    let data = try JSONEncoder().encode(captureKeyboardContext())
    guard let output = String(data: data, encoding: .utf8) else {
        throw InputError.focusedElementUnavailable
    }
    print(output)
}

private func emitContext() throws {
    let application = NSWorkspace.shared.frontmostApplication
    let system = AXUIElementCreateSystemWide()
    var focusedValue: CFTypeRef?
    let focusedResult = AXUIElementCopyAttributeValue(
        system,
        kAXFocusedUIElementAttribute as CFString,
        &focusedValue
    )
    // Fail closed: keyboard correction must never rewrite an element whose
    // protection status could not be determined.
    var isSecureField = true
    var windowTitle: String?
    if
        focusedResult == .success,
        let focusedValue,
        CFGetTypeID(focusedValue) == AXUIElementGetTypeID()
    {
        let focused = unsafeDowncast(focusedValue, to: AXUIElement.self)
        isSecureField = false
        var subroleValue: CFTypeRef?
        if AXUIElementCopyAttributeValue(
            focused,
            kAXSubroleAttribute as CFString,
            &subroleValue
        ) == .success {
            isSecureField = (subroleValue as? String) == kAXSecureTextFieldSubrole
        }
    }
    if let processId = application?.processIdentifier {
        let applicationElement = AXUIElementCreateApplication(processId)
        var windowValue: CFTypeRef?
        if AXUIElementCopyAttributeValue(
            applicationElement,
            kAXFocusedWindowAttribute as CFString,
            &windowValue
        ) == .success,
        let windowValue,
        CFGetTypeID(windowValue) == AXUIElementGetTypeID() {
            let window = unsafeDowncast(windowValue, to: AXUIElement.self)
            var titleValue: CFTypeRef?
            if AXUIElementCopyAttributeValue(
                window,
                kAXTitleAttribute as CFString,
                &titleValue
            ) == .success {
                windowTitle = titleValue as? String
            }
        }
    }
    let context = ApplicationContext(
        applicationName: application?.localizedName,
        applicationId: application?.bundleIdentifier,
        processId: application?.processIdentifier,
        windowTitle: windowTitle,
        bundlePath: application?.bundleURL?.path,
        executablePath: application?.executableURL?.path,
        isSecureField: isSecureField
    )
    let data = try JSONEncoder().encode(context)
    guard let output = String(data: data, encoding: .utf8) else {
        throw InputError.focusedElementUnavailable
    }
    print(output)
}

private func typeUnicode(_ text: String, processId: Int32? = nil) throws {
    let units = Array(text.utf16)
    for start in stride(from: 0, to: units.count, by: 32) {
        let end = min(start + 32, units.count)
        var chunk = Array(units[start..<end])
        guard
            let keyDown = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
            let keyUp = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false)
        else { throw InputError.focusedElementUnavailable }
        keyDown.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: &chunk)
        keyUp.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: &chunk)
        if let processId {
            keyDown.postToPid(processId)
            keyUp.postToPid(processId)
        } else {
            keyDown.post(tap: .cghidEventTap)
            keyUp.post(tap: .cghidEventTap)
        }
        usleep(2_000)
    }
}

private func replaceRecentText(count: Int, with text: String) throws {
    try replaceRecentText(count: count, with: text, processId: nil)
}

private func replaceRecentText(
    count: Int,
    with text: String,
    processId: Int32?
) throws {
    let source: CGEventSource? = nil
    for _ in 0..<count {
        try postKey(source: source, keycode: 51, shiftKey: false, processId: processId)
    }
    try typeUnicode(text, processId: processId)
}

private func replaceRecentTextThroughAccessibility(
    count: Int,
    with text: String
) -> Bool {
    let system = AXUIElementCreateSystemWide()
    var focusedValue: CFTypeRef?
    guard
        AXUIElementCopyAttributeValue(
            system,
            kAXFocusedUIElementAttribute as CFString,
            &focusedValue
        ) == .success,
        let focusedValue,
        CFGetTypeID(focusedValue) == AXUIElementGetTypeID()
    else { return false }

    let focused = unsafeDowncast(focusedValue, to: AXUIElement.self)
    var selectedRangeValue: CFTypeRef?
    guard
        AXUIElementCopyAttributeValue(
            focused,
            kAXSelectedTextRangeAttribute as CFString,
            &selectedRangeValue
        ) == .success,
        let selectedRangeValue,
        CFGetTypeID(selectedRangeValue) == AXValueGetTypeID()
    else { return false }

    let selectedRange = unsafeDowncast(selectedRangeValue, to: AXValue.self)
    guard AXValueGetType(selectedRange) == .cfRange else { return false }
    var caretRange = CFRange()
    guard
        AXValueGetValue(selectedRange, .cfRange, &caretRange),
        caretRange.length == 0,
        caretRange.location >= count
    else { return false }

    var replacementRange = CFRange(
        location: caretRange.location - count,
        length: count
    )
    guard let replacementRangeValue = AXValueCreate(.cfRange, &replacementRange) else {
        return false
    }
    guard AXUIElementSetAttributeValue(
        focused,
        kAXSelectedTextRangeAttribute as CFString,
        replacementRangeValue
    ) == .success else { return false }

    if AXUIElementSetAttributeValue(
        focused,
        kAXSelectedTextAttribute as CFString,
        text as CFString
    ) == .success {
        return true
    }

    // Some controls expose a readable selection range but reject selected
    // text replacement. Restore the caret before falling back to key events.
    var originalCaretRange = caretRange
    if let originalCaretValue = AXValueCreate(.cfRange, &originalCaretRange) {
        _ = AXUIElementSetAttributeValue(
            focused,
            kAXSelectedTextRangeAttribute as CFString,
            originalCaretValue
        )
    }
    return false
}

private func postKey(
    source: CGEventSource?,
    keycode: CGKeyCode,
    shiftKey: Bool,
    processId: Int32?
) throws {
    guard
        let keyDown = CGEvent(keyboardEventSource: source, virtualKey: keycode, keyDown: true),
        let keyUp = CGEvent(keyboardEventSource: source, virtualKey: keycode, keyDown: false)
    else { throw InputError.focusedElementUnavailable }
    if shiftKey {
        keyDown.flags = .maskShift
        keyUp.flags = .maskShift
    }
    if let processId {
        keyDown.postToPid(processId)
        keyUp.postToPid(processId)
    } else {
        keyDown.post(tap: .cghidEventTap)
        keyUp.post(tap: .cghidEventTap)
    }
    // A 1 ms spacing keeps AppKit controls reliable while making a typical
    // corrected word replay in roughly 12–20 ms.
    usleep(1_000)
}

private func insertThroughAccessibility(_ text: String) throws {
    let system = AXUIElementCreateSystemWide()
    var focusedValue: CFTypeRef?
    let focusedResult = AXUIElementCopyAttributeValue(
        system,
        kAXFocusedUIElementAttribute as CFString,
        &focusedValue
    )
    guard
        focusedResult == .success,
        let focusedValue,
        CFGetTypeID(focusedValue) == AXUIElementGetTypeID()
    else { throw InputError.focusedElementUnavailable }
    let focused = unsafeDowncast(focusedValue, to: AXUIElement.self)
    let result = AXUIElementSetAttributeValue(
        focused,
        kAXSelectedTextAttribute as CFString,
        text as CFString
    )
    guard result == .success else { throw InputError.accessibilityInsertionFailed(result) }
}
