const SLACK_CHUNK_LIMIT = 3_500;

function escapeSlackText(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * Convert standard Markdown into Slack mrkdwn while keeping fenced code blocks,
 * inline code, and links intact and escaping raw Slack control characters.
 */
export function markdownToSlackMrkdwn(markdown: string): string {
  const tokens: string[] = [];
  const stash = (value: string) => {
    const id = `\u0000TOKEN_${tokens.length}\u0000`;
    tokens.push(value);
    return id;
  };

  let text = markdown.replace(/\r\n/g, "\n").trim();

  // 1. Protect fenced code blocks.
  text = text.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_match, _lang: string, code: string) => {
    return stash(`\`\`\`\n${escapeSlackText(code.replace(/\n$/, ""))}\n\`\`\``);
  });

  // 2. Protect inline code spans.
  text = text.replace(/`([^`\n]+)`/g, (_match, code: string) => {
    return stash(`\`${escapeSlackText(code)}\``);
  });

  // 3. Convert Markdown links [label](https://...) into Slack <url|label>.
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_match, label: string, url: string) => {
    return stash(`<${escapeSlackText(url)}|${escapeSlackText(label)}>`);
  });

  // 4. Escape remaining &, <, > in plain text.
  text = escapeSlackText(text);

  // 5. Headings (# Title -> *Title*)
  text = text.replace(/^[ \t]*#{1,6}[ \t]+(.+?)[ \t]*#*$/gm, "*$1*");

  // 6. Bold + italic (***text***) -> *_text_*
  text = text.replace(/\*\*\*([^*\n]+?)\*\*\*/g, "*_$1_*");

  // 7. Bold (**text** or __text__) -> *text*
  text = text.replace(/\*\*([^*\n]+?)\*\*/g, "*$1*");
  text = text.replace(/__([^_\n]+?)__/g, "*$1*");

  // 8. Strikethrough (~~text~~) -> ~text~
  text = text.replace(/~~([^~\n]+?)~~/g, "~$1~");

  // 9. Unordered list bullets (- item or * item) -> • item
  text = text.replace(/^([ \t]*)[-*][ \t]+/gm, "$1• ");

  // 10. Restore stashed code blocks, inline code, and links.
  return text.replace(/\u0000TOKEN_(\d+)\u0000/g, (_match, index: string) => tokens[Number(index)] ?? "");
}

/**
 * Split Slack mrkdwn into <= 3,500-char chunks without breaking fenced code blocks.
 */
export function splitSlackMessage(markdown: string, limit = SLACK_CHUNK_LIMIT): string[] {
  const formatted = markdownToSlackMrkdwn(markdown);
  if (!formatted) return [];
  if (formatted.length <= limit) return [formatted];

  const lines = formatted.split("\n");
  const chunks: string[] = [];
  let current = "";
  let inCodeBlock = false;

  const pushCurrent = () => {
    const body = inCodeBlock ? `${current}\n\`\`\`` : current;
    const trimmed = body.trim();
    if (trimmed) chunks.push(trimmed);
    current = inCodeBlock ? "```\n" : "";
  };

  for (const line of lines) {
    const fenceCount = (line.match(/```/g) ?? []).length;
    const next = current ? `${current}\n${line}` : line;
    const effectiveLimit = inCodeBlock ? limit - 6 : limit;

    if (next.length > effectiveLimit && current) {
      pushCurrent();
    }

    if (line.length > effectiveLimit) {
      const chars = Array.from(line);
      let offset = 0;
      while (offset < chars.length) {
        const piece = chars.slice(offset, offset + effectiveLimit).join("");
        const candidate = current ? `${current}\n${piece}` : piece;
        if (candidate.length > effectiveLimit && current) {
          pushCurrent();
        }
        current = current ? `${current}\n${piece}` : piece;
        offset += effectiveLimit;
        if (offset < chars.length) pushCurrent();
      }
    } else {
      current = current ? `${current}\n${line}` : line;
    }

    if (fenceCount % 2 === 1) {
      inCodeBlock = !inCodeBlock;
    }
  }

  if (current.trim() && current.trim() !== "```") {
    const finalChunk = inCodeBlock ? `${current}\n\`\`\`` : current;
    chunks.push(finalChunk.trim());
  }

  return chunks;
}
