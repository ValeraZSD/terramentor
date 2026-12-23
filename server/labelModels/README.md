# The label finder's models

`server/labelFinder.js` finds the labels of a diagram with these files. They run
on the learner's machine, inside the server, and are never downloaded.

| File | What it does | From | SHA-256 |
|---|---|---|---|
| `find.onnx` | marks the pixels that are writing | [PaddlePaddle/PP-OCRv6_tiny_det_onnx](https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_det_onnx), revision `2ba1506c0380b8f0b03dd142459aac66d4421f6c`, `inference.onnx` | `193bab7a04fca699a6c82e6abb5b81bdb28177f0abd4062552b04908dafb19f8` |
| `read.onnx` | reads one line | [PaddlePaddle/PP-OCRv6_small_rec_onnx](https://huggingface.co/PaddlePaddle/PP-OCRv6_small_rec_onnx), revision `b8f84f0b80c529de40b4fbb3544b84fa7233a513`, `inference.onnx` | `5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634` |
| `characters.txt` | the characters it can answer, in its order | `character_dict` in that repository's `inference.yml`, joined into one line | `42e8a0edc6ce53421aee16ff2c668b42d38a9e32a2b0056ffdcfaaeaf06f1b46` |

`labelFinderWorker.js` checks the SHA-256 of each before it loads it, so a new
file needs its new hash there and here.

The engine that runs them is ONNX Runtime, from the npm package `onnxruntime-web`,
which carries no licence file: `onnxruntime-LICENSE.txt` and
`onnxruntime-ThirdPartyNotices.txt` are those of its repository at the tag of the
installed version. A new version of the package needs both again.

The reader knows Chinese, Japanese, English and the other languages in Latin
letters. Of a word in another script (Greek, Cyrillic, Arabic, Hebrew, Hindi,
Thai, Korean) only the place is found.

By the PaddleOCR team at PaddlePaddle, code and weights under the Apache License
2.0 (`LICENSE.txt`). The model files are unchanged but for their names.
