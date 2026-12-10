import { describe, expect, it, vi } from 'vitest'
import { RecordingController } from '../src/modules/dictation/recording-controller'
import type { RecordingResult } from '../src/shared/contracts'
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: Error) => void; const promise = new Promise<T>((a,b) => {resolve=a;reject=b}); return {promise,resolve,reject} }
const result = (text: string): RecordingResult => ({ transcript:text,engine:'test',latencyMs:1,insertion:'skipped',recordingPath:'' })
function setup() {
  let sequence=0
  const driver={begin:vi.fn(async(_id:string)=>{}),capture:vi.fn(async(_id:string)=>{}),finish:vi.fn(async(_id:string,_duration:number)=>result('current')),cancel:vi.fn(async(_id:string)=>{})}
  const ui={state:vi.fn(async(_state:string,_id:string)=>{}),result:vi.fn(async(_result:RecordingResult)=>{}),error:vi.fn()}
  return {driver,ui,controller:new RecordingController(driver,ui,()=>String(++sequence))}
}
describe('recording session ownership',()=>{
  it('detaches microphone resources before publishing idle for a new start',async()=>{
    const {driver,ui,controller}=setup();const order:string[]=[]
    await controller.start()
    driver.cancel.mockImplementation(async()=>{order.push('release')})
    ui.state.mockImplementation(async state=>{if(state==='idle')order.push('idle')})
    await controller.cancel()
    expect(order).toEqual(['release','idle'])
  })
  it('remembers release while microphone startup is pending',async()=>{
    const {driver,ui,controller}=setup();const pending=deferred<void>();driver.capture.mockReturnValueOnce(pending.promise)
    const started=controller.start();await vi.waitFor(()=>expect(driver.capture).toHaveBeenCalledOnce())
    await controller.stop();expect(driver.finish).not.toHaveBeenCalled()
    pending.resolve();await started
    expect(driver.finish).toHaveBeenCalledOnce();expect(ui.result).toHaveBeenCalledWith(result('current'));expect(controller.state).toBe('idle')
  })
  it('coalesces button completion and key release into one finish',async()=>{
    const {driver,controller}=setup();const pending=deferred<RecordingResult>();driver.finish.mockReturnValueOnce(pending.promise)
    await controller.start();const a=controller.stop();const b=controller.stop();await vi.waitFor(()=>expect(driver.finish).toHaveBeenCalledOnce())
    pending.resolve(result('once'));await Promise.all([a,b]);expect(driver.finish).toHaveBeenCalledOnce()
  })
  it('never publishes cancelled ASR text into the next dictation',async()=>{
    const {driver,ui,controller}=setup();const old=deferred<RecordingResult>();driver.finish.mockReturnValueOnce(old.promise)
    await controller.start();const finishing=controller.stop();await vi.waitFor(()=>expect(driver.finish).toHaveBeenCalledOnce())
    await controller.cancel('1');await controller.start();expect(controller.activeId).toBe('2')
    old.resolve(result('OLD'));await finishing
    expect(ui.result).not.toHaveBeenCalled();expect(controller.activeId).toBe('2');expect(controller.state).toBe('recording')
    await controller.stop();expect(ui.result).toHaveBeenCalledExactlyOnceWith(result('current'))
  })
  it('ignores a delayed cancellation for a previous session',async()=>{
    const {driver,controller}=setup();await controller.start();await controller.cancel('1');await controller.start()
    await controller.cancel('1');expect(controller.activeId).toBe('2');expect(driver.cancel).toHaveBeenCalledTimes(1)
  })
  it('does not let a late startup failure reset a new capture',async()=>{
    const {driver,ui,controller}=setup();const old=deferred<void>();driver.capture.mockReturnValueOnce(old.promise)
    const starting=controller.start();await vi.waitFor(()=>expect(driver.capture).toHaveBeenCalledOnce());await controller.cancel('1');await controller.start()
    old.reject(new Error('old cancelled microphone'));await starting
    expect(controller.activeId).toBe('2');expect(ui.error).not.toHaveBeenCalled()
  })
})
