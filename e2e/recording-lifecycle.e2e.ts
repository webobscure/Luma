import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

test('hidden recorder handles release, pill completion/cancel and late ASR without replaying text', async () => {
  const userData = await mkdtemp(path.join(os.tmpdir(), 'luma-recording-e2e-'))
  const application = await electron.launch({
    args: ['.', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
    env: { ...process.env, CURE_VOICER_E2E:'1', CURE_VOICER_E2E_ASR:'1', CURE_VOICER_SMOKE_USER_DATA:userData }
  })
  let diagnostics=''
  application.process().stderr?.on('data',data=>{diagnostics=(diagnostics+String(data)).slice(-6000)})
  try {
    await application.firstWindow()
    await expect.poll(()=>application.windows().length).toBe(2)
    const page=application.windows().find(w=>w.url().endsWith('/index.html'))!
    const overlay=application.windows().find(w=>w.url().endsWith('/overlay.html'))!
    await page.waitForFunction(()=>Boolean(window.cureVoicer))
    await page.evaluate(async()=>{
      await window.cureVoicer.updatePreferences({historyEnabled:true,insertionMode:'internal-editor',smartCorrectionEnabled:false})
      await window.cureVoicer.completeOnboarding()
    })
    await application.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/index.html'))?.hide())
    const command=async(value:'start'|'stop')=>application.evaluate(({BrowserWindow},value)=>{
      BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/index.html'))?.webContents.send('recording:command',value)
    },value)
    await command('start')
    await expect(page.locator('body')).toHaveAttribute('data-state','recording')
    await overlay.locator('.cancel-action').click()
    await expect(page.locator('body')).toHaveAttribute('data-state','idle')

    await command('start')
    await expect(page.locator('body')).toHaveAttribute('data-state','recording')
    await page.waitForTimeout(450)
    await overlay.locator('.complete-action').click()
    await expect(page.locator('body')).toHaveAttribute('data-state','transcribing')
    await overlay.locator('.cancel-action').click()
    await expect(page.locator('body')).toHaveAttribute('data-state','idle')

    await application.evaluate(()=>{
      const input=Reflect.get(globalThis,'__lumaTestInput') as {down(event:unknown):void}
      input.down({keycode:3640,altKey:true,metaKey:false,ctrlKey:false,shiftKey:false})
    })
    await expect(page.locator('body')).toHaveAttribute('data-state','recording')
    await page.waitForTimeout(450)
    await application.evaluate(()=>{
      const input=Reflect.get(globalThis,'__lumaTestInput') as {down(event:unknown):void;up(event:unknown):void}
      input.down({keycode:3675,altKey:true,metaKey:true,ctrlKey:false,shiftKey:false})
      input.up({keycode:3640,altKey:false,metaKey:true,ctrlKey:false,shiftKey:false})
      input.up({keycode:3675,altKey:false,metaKey:false,ctrlKey:false,shiftKey:false})
    })
    await expect(page.locator('body')).toHaveAttribute('data-state','idle')
    await expect.poll(()=>page.evaluate(()=>window.cureVoicer.getAppInfo().then(info=>info.history.map(x=>x.text)))).toEqual(['Test dictation 2'])
    await page.waitForTimeout(1700)
    await expect.poll(()=>page.evaluate(()=>window.cureVoicer.getAppInfo().then(info=>info.history.map(x=>x.text)))).toEqual(['Test dictation 2'])
    expect(await page.locator('#resultText').textContent()).toBe('Test dictation 2')
  } catch(error) {
    console.error('Recording test diagnostics:',diagnostics)
    throw error
  } finally {
    await application.evaluate(({app})=>app.exit(0)).catch(()=>undefined)
    await application.close().catch(()=>undefined)
    await rm(userData,{recursive:true,force:true})
  }
})
