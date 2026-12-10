import { legacyPreferencesPatchSchema } from '../../src/shared/validation/legacy-ipc'
import { postProcessTranscript } from '../../src/shared/transcript-postprocessor'
import { buildCorrectionPrompt, buildTransformationPrompt, sanitizeModelCorrection, sanitizeModelTransformation, shouldRunContextualCorrection } from '../../src/shared/smart-correction'
import { noTransformation, removeFillersTransformation, removeRepetitionsTransformation, structuredListTransformation } from '../../src/modules/transformations/built-in-transformations'

import { instructionPresets } from '../../src/modules/transformations/presets'
import { IntegrationRegistry } from '../../src/modules/integrations/integration-registry'
import { createBuiltInIntegrations } from '../../src/modules/integrations/built-in-integrations'
import { VoiceCommandRegistry } from '../../src/modules/commands/voice-command-registry'
import { createBuiltInVoiceCommands } from '../../src/modules/commands/built-in-commands'
import { isPotentiallySensitiveText } from '../../src/modules/clipboard/sensitive-text'

/** Pure text rules shared by Electron, React and the native Rust host.
 * This bundle has no I/O, Node runtime or access to a WebView. */
export async function call(command: string, encoded: string): Promise<string> {
  const data = JSON.parse(encoded)
  let value: unknown
  switch (command) {
    case 'validate-preferences': value = legacyPreferencesPatchSchema.parse(data); break
    case 'instruction': value = instructionPresets.find(item => item[0] === data.presetId)?.[2] ?? null; break
    case 'integration': value = await new IntegrationRegistry(createBuiltInIntegrations()).resolve(data.context, data.rules ?? []); break
    case 'sensitive': value = isPotentiallySensitiveText(data.text); break
    case 'voice-command': {
      const noop = async () => {}
      const empty = async () => ''
      const registry = new VoiceCommandRegistry(createBuiltInVoiceCommands({cancel:noop,insertEditorText:empty,copyEditorText:noop,openSettings:noop,repeatLastInsertion:empty,clearEditor:noop,saveNote:noop,undoEditor:noop,transformEditor:empty}))
      for (const [id, config] of Object.entries(data.configuration ?? {})) registry.configure(id, config as {enabled?:boolean;phrases?:string[]})
      value = registry.detect(data.text); break
    }
    case 'normalize': value = postProcessTranscript(data.text, data.terms ?? []); break
    case 'correction-prompt': value = buildCorrectionPrompt(data.text, data); break
    case 'transformation-prompt': value = buildTransformationPrompt(data.text, data.instruction, data.targetLanguage); break
    case 'sanitize-correction': value = sanitizeModelCorrection(data.output, data.text); break
    case 'sanitize-transformation': value = sanitizeModelTransformation(data.output, data.text); break
    case 'should-correct': value = shouldRunContextualCorrection(data.text, data.normalized); break
    case 'transform': {
      const transformation = [noTransformation, removeFillersTransformation, removeRepetitionsTransformation, structuredListTransformation].find(item => item.id === data.presetId)
      if (!transformation) throw new Error('Unknown deterministic transformation')
      value = (await transformation.transform(data.text, data.context ?? {})).transformedText
      break
    }
    default: throw new Error('Unknown text operation')
  }
  return JSON.stringify(value)
}
