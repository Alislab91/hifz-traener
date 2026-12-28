"""Tager imod oplæsninger fra appen og lægger dem på et privat Modal-lager (volumen 'hifz-optagelser').

Kun telefoner, der er åbnet med det private link, sender noget (se tajwid/gem.js). Koden i linket giver kun lov til at
aflevere, ikke til at læse. Lageret kan kun læses med ejerens Modal-nøgle.

Udgiv:  modal deploy server/optagelser.py     (kræver hemmeligheden 'hifz-gem' med KODE_SHA256)
Hent:   modal volume get hifz-optagelser 2026-12-28 mappe/
Slet:   modal volume rm -r hifz-optagelser 2026-12-28

Hver stump ligger som <dag>/<telefon>-<oplæsning>-<nr>.wav (16 kHz, mono) og .json (vers, tider, grønne og røde ord).
Besked fra appen: 'HFZ1' + uint32 (længden af json, little endian) + json + lyd (int16, little endian).
"""
import hashlib, hmac, json, os, re, struct, time, wave
import modal

app = modal.App('hifz-gem')
vol = modal.Volume.from_name('hifz-optagelser', create_if_missing=True)
img = modal.Image.debian_slim(python_version='3.12').pip_install('fastapi==0.115.6')

ORIGINS = ['https://alislab91.github.io']
MAX_BODY = 4_000_000          # et minut lyd er 1,9 MB
MAX_JSON = 400_000
MAX_DAY = 3_000_000_000       # værn mod misbrug: højst 3 GB om dagen (ca. 26 timer)
ID = re.compile(r'[a-z0-9]{6,24}')


async def nothing():
    pass


def make(root, code_hash, commit=nothing, origins=ORIGINS):
    from fastapi import FastAPI, Request
    from fastapi.middleware.cors import CORSMiddleware
    from fastapi.responses import JSONResponse
    api = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    api.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=['POST'])
    no = lambda status, why: JSONResponse({'ok': False, 'why': why}, status)

    @api.post('/')
    async def save(req: Request):
        body = bytearray()
        async for part in req.stream():
            body += part
            if len(body) > MAX_BODY:
                return no(413, 'for stor')
        if len(body) < 8 or body[:4] != b'HFZ1':
            return no(400, 'format')
        n = struct.unpack('<I', body[4:8])[0]
        if n > MAX_JSON or 8 + n > len(body) or (len(body) - 8 - n) % 2:
            return no(400, 'format')
        try:
            meta = json.loads(bytes(body[8:8 + n]))
            code, phone, sess, nr = str(meta.pop('kode')), str(meta['telefon']), str(meta['id']), int(meta['nr'])
        except Exception:
            return no(400, 'json')
        if not hmac.compare_digest(hashlib.sha256(code.encode()).hexdigest(), code_hash):
            return no(403, 'kode')
        if not (ID.fullmatch(phone) and ID.fullmatch(sess) and 0 <= nr < 100000):
            return no(400, 'navn')
        day = os.path.join(root, time.strftime('%Y-%m-%d', time.gmtime()))
        os.makedirs(day, exist_ok=True)
        if sum(e.stat().st_size for e in os.scandir(day)) > MAX_DAY:
            return no(429, 'dagens plads er brugt')
        base = os.path.join(day, f'{phone}-{sess}-{nr:05d}')
        pcm = bytes(body[8 + n:])
        if pcm:
            with wave.open(base + '.wav', 'wb') as w:
                w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000); w.writeframes(pcm)
        with open(base + '.json', 'w', encoding='utf8') as f:
            json.dump({**meta, 'modtaget': round(time.time(), 1), 'sek': round(len(pcm) / 32000, 2)}, f, ensure_ascii=False)
        await commit()
        return {'ok': True}

    return api


@app.function(image=img, volumes={'/d': vol}, secrets=[modal.Secret.from_name('hifz-gem')], cpu=0.125, memory=256,
              max_containers=1, scaledown_window=60, timeout=60)
@modal.concurrent(max_inputs=8)
@modal.asgi_app(label='hifz-gem')
def web():
    return make('/d', os.environ['KODE_SHA256'], vol.commit.aio)
