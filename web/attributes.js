// Only report attributes explicitly present in the title or preview.
// A resolution or parameter label is not a verification of file contents.
export function attributes(kind, text) {
  const value = text.normalize("NFKC").toUpperCase();
  const fields = {};
  const labels = (field, pattern, format = (s) => s) => {
    const hits = new Set(Array.from(value.matchAll(pattern), (m) => format(m[1])));
    if (hits.size) fields[field] = [...hits].join(" / ");
  };
  if (kind === "film") {
    labels(
      "分辨率",
      /(?:^|[^0-9])(8K|4K|2K|4320P|2160P|1440P|1080P|720P|480P)(?![0-9])/g,
      (s) => ({ "2160P": "4K", "4320P": "8K" })[s] || s,
    );
    labels(
      "编码",
      /(?:^|[^A-Z])(H[. ]?26[45]|X26[45]|HEVC|AV1|AVC|VP9)(?![A-Z0-9])/g,
      (s) => ({ H265: "HEVC", X265: "HEVC", H264: "AVC", X264: "AVC" })[s.replace(/[. ]/g, "")] || s,
    );
    labels("画面", /(HDR10\+?|HDR|DOLBY VISION|杜比视界|SDR)/g, (s) =>
      s === "DOLBY VISION" ? "杜比视界" : s,
    );
  }
  if (kind === "model") {
    labels("参数量", /(?<!\d|\d\.)(\d+(?:\.\d+)?[BM])(?=$|[^A-Z0-9])/g);
    labels(
      "精度",
      /(?:^|[^A-Z0-9])(BF16|FP(?:32|16|8|4)|INT[48]|Q[2-8](?:_[A-Z0-9]+){0,2}|AWQ|GPTQ)(?![A-Z0-9])/g,
    );
  }
  if (kind === "software") {
    labels(
      "系统",
      /(?:^|[^A-Z])(WINDOWS|WIN(?:32|64)|LINUX|MACOS|DARWIN|ANDROID|IOS|DMG|EXE|MSI|APPIMAGE)(?![A-Z])/g,
      (s) =>
        ({
          WINDOWS: "Windows",
          WIN32: "Windows",
          WIN64: "Windows",
          LINUX: "Linux",
          APPIMAGE: "Linux",
          DARWIN: "macOS",
          MACOS: "macOS",
          DMG: "macOS",
          EXE: "Windows",
          MSI: "Windows",
          ANDROID: "Android",
          IOS: "iOS",
        })[s] || s,
    );
    labels(
      "架构",
      /(?:^|[^A-Z0-9])(ARM64|AARCH64|X86_64|X64|AMD64|X86|ARMV7)(?![A-Z0-9])/g,
      (s) => ({ AARCH64: "ARM64", X86_64: "x64", AMD64: "x64", X64: "x64" })[s] || s,
    );
  }
  if (kind === "film" || kind === "book" || kind === "paper")
    labels("年份", /(?:^|[^0-9])((?:19|20)\d{2})(?![0-9P])/g);
  return fields;
}
