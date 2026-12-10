import { afterEach, describe, expect, it, vi } from 'vitest'
import { AudioRecorder } from '../src/renderer/audio-recorder'
function deferred<T>() { let resolve!: (value:T)=>void; const promise=new Promise<T>(done=>{resolve=done});return {promise,resolve} }
class Node { gain={value:1};connect=vi.fn();disconnect=vi.fn() }
class Worklet extends Node {
  static nodes:Worklet[]=[]
  port:{onmessage:((event:{data:unknown})=>void)|null;postMessage:(data:unknown)=>void}={onmessage:null,postMessage:()=>{}}
  constructor(){super();Worklet.nodes.push(this)}
  samples(values:number[]){this.port.onmessage?.({data:new Float32Array(values).buffer})}
}
class Context {
  state='running'; sampleRate=16000;destination={};audioWorklet={addModule:async()=>{}};
  createMediaStreamSource(){return new Node()};createGain(){return new Node()};resume=async()=>{};suspend=async()=>{};close=async()=>{this.state='closed'}
}
function setup(){
  Worklet.nodes=[];const track={stop:vi.fn()};const stream={getTracks:()=>[track]};const getUserMedia=vi.fn<() => Promise<{getTracks():{stop():void}[]}>>(async()=>stream)
  vi.stubGlobal('navigator',{mediaDevices:{getUserMedia}});vi.stubGlobal('window',{location:{href:'file:///app/index.html'}});vi.stubGlobal('AudioContext',Context);vi.stubGlobal('AudioWorkletNode',Worklet)
  return {recorder:new AudioRecorder(()=>{}),getUserMedia,track,stream}
}
afterEach(()=>vi.unstubAllGlobals())
describe('audio capture boundaries',()=>{
  it('flushes queued final samples before closing the session',async()=>{
    const {recorder}=setup();await recorder.start({sessionId:'one',deviceId:'',maxDurationMs:1000})
    const node=Worklet.nodes[0]!;node.samples([0.1,0.2]);node.port.postMessage=()=>{node.samples([0.3]);node.port.onmessage?.({data:{type:'flushed'}})}
    const audio=await recorder.stop('one');expect([...audio]).toHaveLength(3);expect(audio[2]).toBeCloseTo(0.3)
  })
  it('ignores late old worklet messages after a new capture begins',async()=>{
    const {recorder}=setup();await recorder.start({sessionId:'old',deviceId:'',maxDurationMs:1000});const oldHandler=Worklet.nodes[0]!.port.onmessage!
    await recorder.cancel('old');await recorder.start({sessionId:'new',deviceId:'',maxDurationMs:1000})
    oldHandler({data:new Float32Array([0.9]).buffer});const node=Worklet.nodes[1]!;node.samples([0.2]);node.port.postMessage=()=>node.port.onmessage?.({data:{type:'flushed'}})
    const audio=await recorder.stop('new');expect(audio.length).toBe(1);expect(audio[0]).toBeCloseTo(0.2)
  })
  it('stops a late microphone stream without closing the next session',async()=>{
  const {recorder,getUserMedia}=setup();const late=deferred<{getTracks:()=>{stop:()=>void}[]}>();getUserMedia.mockReturnValueOnce(late.promise)
    const starting=recorder.start({sessionId:'old',deviceId:'',maxDurationMs:1000}).catch(error=>error)
    await vi.waitFor(()=>expect(getUserMedia).toHaveBeenCalledOnce())
    await recorder.cancel('old');await recorder.start({sessionId:'new',deviceId:'',maxDurationMs:1000})
    const stopped=vi.fn();late.resolve({getTracks:()=>[{stop:stopped}]});await starting;expect(stopped).toHaveBeenCalled()
    const node=Worklet.nodes[0]!;node.samples([0.4]);node.port.postMessage=()=>node.port.onmessage?.({data:{type:'flushed'}})
    expect((await recorder.stop('new')).length).toBe(1)
  })
})
