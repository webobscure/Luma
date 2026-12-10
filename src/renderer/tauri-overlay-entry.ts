import type { CureVoicerOverlayApi } from '../shared/contracts'
import { subscribe } from './tauri/desktop-api'
const invoke = <T>(command: string, payload: unknown = null): Promise<T> => (window as unknown as {__TAURI__: {core: {invoke<T>(name:string,args:unknown):Promise<T>}}}).__TAURI__.core.invoke<T>('desktop', {command,payload})
const notify = (command:string,payload?:unknown):void => {void invoke(command,payload).catch(console.error)}
const api: CureVoicerOverlayApi = {
  getOverlayInfo: () => invoke('overlay:get-info'),
  beginOverlayDrag: () => notify('overlay:begin-drag'), endOverlayDrag: () => notify('overlay:end-drag'), showOverlayMenu: () => notify('overlay:show-menu'),
  recordingAction: action => notify('overlay:recording-action',action),
  onOverlayState: cb => subscribe('overlay:state',cb), onOverlayAudioLevel: cb => subscribe('overlay:audio-level',cb), onOverlayPreferencesChanged: cb => subscribe('overlay:preferences-changed',cb)
}
window.cureVoicerOverlay=api
void import('./overlay')
