void (async()=>{
 const invoke=window.__TAURI__.core.invoke
 const deadline=Date.now()+15000
 while(!window.cureVoicer||!document.querySelector('#appReactRoot')?.textContent){if(Date.now()>deadline)throw Error('React did not mount');await new Promise(r=>setTimeout(r,25))}
 const api=window.cureVoicer
 const initial=await api.getAppInfo()
 const button=[...document.querySelectorAll('#hotkeysReactRoot .command-setting-card')].find(card=>card.querySelector('.command-setting-copy span')?.textContent==='keyboard.switch-layout')?.querySelector('button')
 if(!button)throw Error('Missing layout shortcut control')
 document.querySelectorAll('.nav-item').forEach(item=>{if(item.textContent.includes('Горячие клавиши')||item.textContent.includes('Keyboard shortcuts'))item.click()})
 const paneDeadline=Date.now()+5000
 while(!button.getClientRects().length){if(Date.now()>paneDeadline)throw Error('Shortcut pane did not become visible');await new Promise(r=>setTimeout(r,10))}
 button.click()
 const captureDeadline=Date.now()+5000
 while(document.activeElement!==button||!button.classList.contains('is-capturing')){if(Date.now()>captureDeadline)throw Error('WebKit click did not focus and arm shortcut capture');await new Promise(r=>setTimeout(r,10))}
 button.dispatchEvent(new KeyboardEvent('keydown',{code:'F8',key:'F8',bubbles:true}))
 while((await api.getAppInfo()).preferences.shortcutBindings['keyboard.switch-layout']!=='F8'){if(Date.now()>captureDeadline)throw Error('Shortcut was not saved');await new Promise(r=>setTimeout(r,10))}
 await api.updatePreferences({shortcutBindings:initial.preferences.shortcutBindings})
 const report=await invoke('smoke_native_scenario')
 report.webkitShortcutMouseCapture=true
 report.shortcutPreferenceRoundTrip=true
 await invoke('smoke_report',{result:report})
})().catch(error=>{void window.__TAURI__.core.invoke('smoke_report',{result:{ok:false,error:String(error),stack:error.stack}})})
