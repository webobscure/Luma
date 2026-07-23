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
        }
    }
}

@main
struct CureVoicerInput {
    static func main() {
        do {
            guard CommandLine.arguments.count >= 2 else { throw InputError.invalidArguments }
            let command = CommandLine.arguments[1]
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
    guard
        let source = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue(),
        let pointer = TISGetInputSourceProperty(source, kTISPropertyInputSourceID)
    else {
        print("unknown")
        return
    }
    let identifier = Unmanaged<CFString>.fromOpaque(pointer).takeUnretainedValue() as String
    if identifier.localizedCaseInsensitiveContains("Russian") {
        print("ru")
    } else if
        identifier.localizedCaseInsensitiveContains("US") ||
        identifier.localizedCaseInsensitiveContains("ABC") ||
        identifier.localizedCaseInsensitiveContains("British")
    {
        print("en")
    } else {
        print("unknown")
    }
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
