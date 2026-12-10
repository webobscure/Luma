import { createTauriDesktopApi } from './tauri/desktop-api'
window.cureVoicer = createTauriDesktopApi()
// Install the transport before the shared renderer starts.
void import('./index')
