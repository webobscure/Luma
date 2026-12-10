# Third-party notices

## NVIDIA Parakeet TDT 0.6B V3

Luma can download and use NVIDIA's `parakeet-tdt-0.6b-v3` speech
recognition model and the sherpa-onnx INT8 conversion maintained by the
Next-gen Kaldi project.

- Original model: https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3
- ONNX conversion: https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8
- License: Creative Commons Attribution 4.0 International (CC BY 4.0)
- Copyright: NVIDIA Corporation and respective contributors

License text: https://creativecommons.org/licenses/by/4.0/legalcode

## sherpa-onnx

- Project: https://github.com/k2-fsa/sherpa-onnx
- License: Apache License 2.0
- Copyright: The Next-gen Kaldi team and contributors

License text: https://www.apache.org/licenses/LICENSE-2.0

## Qwen3.5-0.8B

Luma can optionally download the GGUF conversion of Qwen3.5-0.8B for
local transcript correction.

- Original model: https://huggingface.co/Qwen/Qwen3.5-0.8B
- GGUF conversion: https://huggingface.co/ggml-org/Qwen3.5-0.8B-GGUF
- License: Apache License 2.0
- Copyright: Alibaba Cloud and respective contributors

License text: https://www.apache.org/licenses/LICENSE-2.0

## Native macOS host

The macOS host also uses Tauri (MIT/Apache-2.0), CPAL (Apache-2.0),
rusqlite (MIT), Tokio (MIT), QuickJS/rquickjs (MIT), and llama.cpp /
llama-cpp-2 (MIT). Their source license notices are retained in the dependency
registries and lockfiles. FluidAudio / Core ML remains the speech engine.
