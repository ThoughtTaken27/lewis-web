# Lewis web test

Checks whether an iPhone can run the Kokoro "Lewis" voice in a Home Screen web app: loading, sound, speed, a long reading, and the lock screen.

GitHub Actions prepares the voice, tests it in Chromium and in Mobile Safari (iPhone simulator), and publishes `site/`.

- `site/worker.js`: runs the voice. Weights go to disk in checked pieces and are read one tensor at a time, to stay under Safari's memory limit.
- `site/app.js`: runs the test. Every step is saved, so a page Safari closes picks up with the next way of running the voice.
- `tools/prepare.py`: splits the model and turns the passage into sounds.

Voice: [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) (Apache 2.0), [ONNX build](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX). Runtime: [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) (MIT). Passage: "The Red-Headed League" (public domain).
