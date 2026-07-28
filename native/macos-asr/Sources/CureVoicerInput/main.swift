import ApplicationServices
import AppKit
import Carbon
import CoreGraphics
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
            "Cure Voicer requires Accessibility permission"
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
    var lastRequestedLayout: String?
    var lastRequestedAt: TimeInterval = 0
}

private let keyboardInputSourceCache = KeyboardInputSourceCache()

private struct InputRequest: Decodable {
    let id: String
    let type: String
    let targetLayout: String?
    let deletionCount: Int?
    let expectedProcessId: Int32?
    let keystrokes: [InputKeystroke]?
}

private struct InputKeystroke: Decodable {
    let keycode: Int
    let shiftKey: Bool
}

private struct InputResponse: Encodable {
    let id: String?
    let event: String?
    let layout: String?
    let error: String?
    let errorCode: String?

    static func ready() -> InputResponse {
        InputResponse(id: nil, event: "ready", layout: nil, error: nil, errorCode: nil)
    }

    static func success(id: String, layout: String? = nil) -> InputResponse {
        InputResponse(id: id, event: nil, layout: layout, error: nil, errorCode: nil)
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

private func emitKeyboardLayout() {
    print(currentKeyboardLayout())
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
            case "layout":
                emitProtocol(.success(id: request.id, layout: currentKeyboardLayout()))
            case "ensure-layout":
                guard let targetLayout = request.targetLayout else {
                    throw InputError.invalidArguments
                }
                try ensureKeyboardLayout(targetLayout)
                emitProtocol(.success(id: request.id, layout: currentKeyboardLayout()))
            case "toggle-layout":
                let observedLayout = currentKeyboardLayout()
                guard observedLayout == "en" || observedLayout == "ru" else {
                    throw InputError.keyboardLayoutUnavailable("Russian or English")
                }
                let now = ProcessInfo.processInfo.systemUptime
                let previousRequestIsPending = keyboardInputSourceCache.lastRequestedLayout != nil &&
                    now - keyboardInputSourceCache.lastRequestedAt < 0.5 &&
                    observedLayout != keyboardInputSourceCache.lastRequestedLayout
                // TISSelectInputSource is asynchronous. During rapid toggles
                // macOS can still report the source that preceded our last
                // request, so alternate from the requested source until the OS
                // catches up instead of selecting the same layout twice.
                let effectiveLayout = previousRequestIsPending
                    ? keyboardInputSourceCache.lastRequestedLayout!
                    : observedLayout
                let targetLayout = effectiveLayout == "en" ? "ru" : "en"
                try selectKeyboardLayout(targetLayout, waitForActivation: false)
                emitProtocol(.success(id: request.id, layout: targetLayout))
            case "correct":
                guard
                    AXIsProcessTrusted(),
                    let targetLayout = request.targetLayout,
                    let deletionCount = request.deletionCount,
                    (1...128).contains(deletionCount),
                    let keystrokes = request.keystrokes,
                    keystrokes.count == deletionCount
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
                try ensureKeyboardLayout(targetLayout)
                try replaceRecentText(
                    count: deletionCount,
                    with: keystrokes,
                    processId: request.expectedProcessId
                )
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

private func currentKeyboardLayout() -> String {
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
    if currentKeyboardLayout() == targetLayout {
        rememberRequestedLayout(targetLayout)
        return
    }
    try selectKeyboardLayout(targetLayout, waitForActivation: true)
}

private func selectKeyboardLayout(
    _ targetLayout: String,
    waitForActivation: Bool
) throws {
    for targetSource in keyboardInputSources(for: targetLayout) {
        guard TISSelectInputSource(targetSource) == noErr else { continue }
        if !waitForActivation {
            rememberRequestedLayout(targetLayout)
            return
        }
        for _ in 0..<60 {
            if currentKeyboardLayout() == targetLayout {
                rememberRequestedLayout(targetLayout)
                return
            }
            usleep(1_000)
        }
    }
    throw InputError.keyboardLayoutUnavailable(targetLayout)
}

private func rememberRequestedLayout(_ layout: String) {
    keyboardInputSourceCache.lastRequestedLayout = layout
    keyboardInputSourceCache.lastRequestedAt = ProcessInfo.processInfo.systemUptime
}

private func keyboardInputSources(for targetLayout: String) -> [TISInputSource] {
    if let cached = keyboardInputSourceCache.values[targetLayout] { return cached }
    var matches: [TISInputSource] = []
    var identifiers = Set<String>()
    for includeAllInstalled in [false, true] {
        guard let sources = TISCreateInputSourceList(nil, includeAllInstalled)?
            .takeRetainedValue() as? [TISInputSource] else { continue }
        for source in sources where keyboardLayout(for: source) == targetLayout {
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
        .takeRetainedValue(), keyboardLayout(for: languageSource) == targetLayout {
        let identifier = inputSourceIdentifier(languageSource)
        if identifiers.insert(identifier).inserted {
            matches.append(languageSource)
        }
    }
    keyboardInputSourceCache.values[targetLayout] = matches
    return matches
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
    let isSecureField: Bool
}

private func emitKeyboardContext() throws {
    let application = NSWorkspace.shared.frontmostApplication
    let context = ApplicationContext(
        applicationName: application?.localizedName,
        applicationId: application?.bundleIdentifier,
        processId: application?.processIdentifier,
        windowTitle: nil,
        isSecureField: IsSecureEventInputEnabled()
    )
    let data = try JSONEncoder().encode(context)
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
        isSecureField: isSecureField
    )
    let data = try JSONEncoder().encode(context)
    guard let output = String(data: data, encoding: .utf8) else {
        throw InputError.focusedElementUnavailable
    }
    print(output)
}

private func typeUnicode(_ text: String) throws {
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
        keyDown.post(tap: .cghidEventTap)
        keyUp.post(tap: .cghidEventTap)
        usleep(2_000)
    }
}

private func replaceRecentText(count: Int, with text: String) throws {
    for _ in 0..<count {
        guard
            let keyDown = CGEvent(keyboardEventSource: nil, virtualKey: 51, keyDown: true),
            let keyUp = CGEvent(keyboardEventSource: nil, virtualKey: 51, keyDown: false)
        else { throw InputError.focusedElementUnavailable }
        keyDown.post(tap: .cghidEventTap)
        keyUp.post(tap: .cghidEventTap)
        usleep(1_000)
    }
    try typeUnicode(text)
}

private let macVirtualKeyCodes: [Int: CGKeyCode] = [
    16: 12, 17: 13, 18: 14, 19: 15, 20: 17, 21: 16, 22: 32, 23: 34, 24: 31,
    25: 35, 30: 0, 31: 1, 32: 2, 33: 3, 34: 5, 35: 4, 36: 38, 37: 40,
    38: 37, 44: 6, 45: 7, 46: 8, 47: 9, 48: 11, 49: 45, 50: 46,
    39: 41, 40: 39, 41: 50, 26: 33, 27: 30, 51: 43, 52: 47,
    57: 49, 28: 36, 15: 48
]

private func replaceRecentText(
    count: Int,
    with keystrokes: [InputKeystroke],
    processId: Int32?
) throws {
    guard count == keystrokes.count else { throw InputError.invalidArguments }
    let source: CGEventSource? = nil
    for _ in 0..<count {
        try postKey(source: source, keycode: 51, shiftKey: false, processId: processId)
    }
    for stroke in keystrokes {
        guard let keycode = macVirtualKeyCodes[stroke.keycode] else {
            throw InputError.invalidArguments
        }
        try postKey(
            source: source,
            keycode: keycode,
            shiftKey: stroke.shiftKey,
            processId: processId
        )
    }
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
