import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

export function openSlackReceipts(directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, "slack-receipts.sqlite"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS slack_receipts (
      event_id TEXT PRIMARY KEY,
      message_key TEXT NOT NULL UNIQUE,
      received_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS slack_receipts_received_at ON slack_receipts(received_at);
    CREATE TABLE IF NOT EXISTS slack_conversations (
      conversation_key TEXT PRIMARY KEY,
      session_id TEXT
    );
    CREATE TABLE IF NOT EXISTS slack_settings (
      key TEXT PRIMARY KEY
    );
  `);

  const insert = db.prepare(`
    INSERT INTO slack_receipts (event_id, message_key, received_at)
    VALUES (?, ?, ?) ON CONFLICT DO NOTHING
  `);
  const cleanup = db.prepare("DELETE FROM slack_receipts WHERE received_at < ?");
  const selectConversation = db.prepare("SELECT session_id FROM slack_conversations WHERE conversation_key = ?");
  const insertConversation = db.prepare("INSERT OR IGNORE INTO slack_conversations VALUES (?, ?)");
  const setSession = db.prepare(`
    INSERT INTO slack_conversations (conversation_key, session_id)
    VALUES (?, ?)
    ON CONFLICT(conversation_key) DO UPDATE SET session_id = excluded.session_id
  `);
  const indexed = db.prepare("SELECT 1 FROM slack_settings WHERE key = 'orcha_session_index_v1'");
  const markIndexed = db.prepare("INSERT OR IGNORE INTO slack_settings VALUES ('orcha_session_index_v1')");
  let nextCleanup = 0;

  return {
    getConversation(key: string) {
      const row = selectConversation.get(key);
      return row && { sessionId: typeof row.session_id === "string" ? row.session_id : undefined };
    },
    isIndexed: () => Boolean(indexed.get()),
    adoptSession: (key: string, sessionId: string) => { insertConversation.run(key, sessionId); },
    markIndexed: () => { markIndexed.run(); },
    setSession: (key: string, sessionId: string | null) => { setSession.run(key, sessionId); },
    clearSession: (key: string) => { setSession.run(key, null); },
    claim(eventId: string, messageKey: string, conversation?: string) {
      const now = Date.now();
      if (now >= nextCleanup) {
        cleanup.run(now - RETENTION_MS);
        nextCleanup = now + CLEANUP_INTERVAL_MS;
      }

      db.exec("BEGIN IMMEDIATE");
      try {
        const claimed = Number(insert.run(eventId, messageKey, now).changes) > 0;
        if (claimed && conversation) insertConversation.run(conversation, null);
        db.exec("COMMIT");
        return claimed;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    close: () => db.close(),
  };
}
