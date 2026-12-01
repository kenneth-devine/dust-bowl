"""Pack raw binary files into lossless RGB PNGs (3 bytes/pixel) for hosts that only serve images."""
import sys, json, os, zlib
import numpy as np
from PIL import Image
d = sys.argv[1]
W = 2048
info = {}
for name in ['dem', 'layers', 'lines']:
    raw = open(f'{d}/{name}.bin', 'rb').read()
    n = len(raw)
    H = -(-n // (3 * W))
    buf = np.zeros(H * W * 3, np.uint8); buf[:n] = np.frombuffer(raw, np.uint8)
    rgba = np.concatenate([buf.reshape(H, W, 3), np.full((H, W, 1), 255, np.uint8)], 2)
    Image.fromarray(rgba, 'RGBA').save(f'{d}/{name}.png', optimize=True)
    info[name] = {'len': n, 'adler': zlib.adler32(raw)}
    print(name, n, os.path.getsize(f'{d}/{name}.png'))
json.dump(info, open(f'{d}/pack.json', 'w'))
