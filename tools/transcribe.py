#!/usr/bin/env python3
"""本機轉錄：MP3／影片／合法取得的 YouTube 音檔 → 附時間碼的 TXT、Markdown、SRT。
音檔不會上傳到任何第三方；模型在本機執行（faster-whisper）。

安裝：pip install faster-whisper
用法：python tools/transcribe.py 音檔.mp3 --show gooaye --episode EP721 --out transcripts/
     加 --json-segments 可另外輸出網站可匯入的逐字稿片段（data/podcasts/episodes/<id>.json 的 transcript 欄位）
"""
import argparse, json, os, sys


def ts(sec, srt=False):
    h, rem = divmod(int(sec), 3600)
    m, s = divmod(rem, 60)
    if srt:
        ms = int(round((sec - int(sec)) * 1000))
        return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"
    return f"{h:02d}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"


def write_outputs(segments, base, title):
    with open(base + ".txt", "w", encoding="utf-8") as f:
        for s in segments:
            f.write(f"[{ts(s['start'])}] {s['text']}\n")
    with open(base + ".md", "w", encoding="utf-8") as f:
        f.write(f"# {title}\n\n> 本機轉錄，未完整人工聽校。〔〕標示辨識疑義需人工確認。\n\n")
        for s in segments:
            f.write(f"- **{ts(s['start'])}** {s['text']}\n")
    with open(base + ".srt", "w", encoding="utf-8") as f:
        for i, s in enumerate(segments, 1):
            f.write(f"{i}\n{ts(s['start'], True)} --> {ts(s['end'], True)}\n{s['text']}\n\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("audio")
    ap.add_argument("--show", default="")
    ap.add_argument("--episode", default="")
    ap.add_argument("--out", default="transcripts")
    ap.add_argument("--model", default="large-v3", help="faster-whisper 模型，CPU 可改 medium 或 small")
    ap.add_argument("--device", default="auto")
    ap.add_argument("--json-segments", action="store_true")
    a = ap.parse_args()
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        sys.exit("請先安裝：pip install faster-whisper")
    os.makedirs(a.out, exist_ok=True)
    name = "-".join(x for x in [a.show, a.episode] if x) or os.path.splitext(os.path.basename(a.audio))[0]
    base = os.path.join(a.out, name)
    model = WhisperModel(a.model, device=a.device, compute_type="auto")
    segs, info = model.transcribe(a.audio, language="zh", vad_filter=True, initial_prompt="以下是繁體中文的財經節目。")
    segments = [{"start": s.start, "end": s.end, "text": s.text.strip()} for s in segs if s.text.strip()]
    write_outputs(segments, base, name)
    if a.json_segments:
        with open(base + ".segments.json", "w", encoding="utf-8") as f:
            json.dump([{"time": ts(s["start"]), "text": s["text"]} for s in segments], f, ensure_ascii=False, indent=1)
    print(f"完成：{len(segments)} 段，長度 {ts(info.duration)} → {base}.txt / .md / .srt")


if __name__ == "__main__":
    main()
