"""Turns the public Kokoro voice model into files an iPhone browser can load piece by piece."""
import hashlib, json, os, re, sys, time
import numpy as np, onnx, onnxruntime as ort
from huggingface_hub import hf_hub_download
from misaki import en, espeak

REPO, VOICE, PART = "onnx-community/Kokoro-82M-v1.0-ONNX", "bm_lewis", 8 * 1024 * 1024
SITE = sys.argv[1]
OUT = f"{SITE}/m"
for d in (OUT, "ref", "work"): os.makedirs(d, exist_ok=True)
get = lambda f: hf_hub_download(REPO, f)
sha = lambda b: hashlib.sha256(b).hexdigest()

# Words to sounds, British, the way the voice was trained.
g2p = en.G2P(trf=False, british=True, fallback=espeak.EspeakFallback(british=True))
vocab = json.load(open(get("tokenizer.json"), encoding="utf8"))["model"]["vocab"]
style = np.fromfile(get(f"voices/{VOICE}.bin"), dtype=np.float32).reshape(-1, 256)
lines = []
for p, paragraph in enumerate(open("tools/passage.txt", encoding="utf8").read().strip().split("\n\n")):
    pieces = []
    for s in re.split(r"(?<=[.!?])(?<!Mr\.)(?<!Mrs\.)(?<!Dr\.)\s+|(?<=[.!?][\u201d\u2019])\s+", " ".join(paragraph.split())):
        if pieces and len(pieces[-1]) < 90 and len(pieces[-1]) + len(s) < 230: pieces[-1] += " " + s
        elif s: pieces.append(s)
    for i, s in enumerate(pieces):
        sounds, _ = g2p(s)
        missing = {c for c in sounds if c not in vocab}
        if missing: print("no token for", missing, "in", s[:40])
        ids = [vocab[c] for c in sounds if c in vocab]
        assert 0 < len(ids) <= 500, (len(ids), s)
        lines.append(dict(text=s, tokens=[0, *ids, 0], n=len(ids), p=p, end=i == len(pieces) - 1))
print(len(lines), "lines, longest", max(l["n"] for l in lines), "sounds")
json.dump(lines, open(f"{OUT}/passage.json", "w", encoding="utf8"), ensure_ascii=False, separators=(",", ":"))
style.tofile(f"{OUT}/voice.bin")

# Weights out of the graph and into checked pieces.
manifest = dict(models={})
for name, src in dict(fp32="model.onnx", fp16="model_fp16.onnx", q8="model_quantized.onnx", u8="model_uint8.onnx").items():
    model = onnx.load(get(f"onnx/{src}"))
    for f in os.listdir("work"): os.remove(f"work/{f}")
    onnx.save_model(model, f"work/{name}.onnx", save_as_external_data=True, all_tensors_to_one_file=True, location=f"{name}.data", size_threshold=1024)
    data, graph = open(f"work/{name}.data", "rb").read(), open(f"work/{name}.onnx", "rb").read()
    os.makedirs(f"{OUT}/{name}", exist_ok=True)
    parts = [data[i:i + PART] for i in range(0, len(data), PART)]
    for i, b in enumerate(parts): open(f"{OUT}/{name}/{i}.bin", "wb").write(b)
    open(f"{OUT}/{name}.onnx", "wb").write(graph)
    hashes = [sha(b) for b in parts]
    manifest["models"][name] = dict(id=sha("".join(hashes).encode())[:10], size=len(data), partSize=PART, parts=hashes, graph=sha(graph))
    s = ort.InferenceSession(f"work/{name}.onnx", providers=["CPUExecutionProvider"])
    print(name, f"{len(data) / 1e6:.0f} MB", [(i.name, i.type, i.shape) for i in s.get_inputs()], "ops", len(model.graph.node))
    for k in range(4):
        for speed in (1.0, 1.3):
            l = lines[k]; t = time.time()
            a = s.run(None, dict(input_ids=np.array([l["tokens"]], np.int64), style=style[min(l["n"], 509)][None], speed=np.array([speed], np.float32)))[0].reshape(-1)
            a.astype(np.float32).tofile(f"ref/{name}-{k}-{speed}.f32")
            print(f"  {name} line {k} at {speed}: {len(a) / 24000:.2f}s of speech in {time.time() - t:.2f}s")
json.dump(manifest, open(f"{OUT}/manifest.json", "w"), separators=(",", ":"))
