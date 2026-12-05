import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export const sessionAge = 30 * 24 * 60 * 60;
const hash = secret => createHash("sha256").update(secret).digest("hex");

function makeKey() {
  const secret = randomBytes(16).toString("hex");
  return { key: secret.toUpperCase().match(/.{4}/g).join("-"), keyHash: hash(secret) };
}

function keyHash(key) {
  if (typeof key !== "string" || key.length > 256) return null;
  const normalized = key.replace(/[\s\u200B-\u200D\u2060\p{Dash_Punctuation}]/gu, "");
  return /^[\da-f]{32}$/i.test(normalized) ? hash(normalized.toLowerCase()) : null;
}

function publicProfile(row) {
  return { id: row.id, revision: row.revision, save: JSON.parse(row.save) };
}

export function openProfileStore(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 1500;
    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY NOT NULL,
      key_hash TEXT NOT NULL UNIQUE,
      revision INTEGER NOT NULL CHECK (revision >= 1),
      save TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY NOT NULL,
      profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS sessions_by_profile ON sessions(profile_id);
    CREATE INDEX IF NOT EXISTS sessions_by_expiry ON sessions(expires_at);
  `);

  const insertProfile = db.prepare("INSERT INTO profiles VALUES (?, ?, 1, ?)");
  const profileByKey = db.prepare("SELECT id, revision, save FROM profiles WHERE key_hash = ?");
  const updateSave = db.prepare("UPDATE profiles SET save = ?, revision = revision + 1 WHERE id = ? AND revision = ? RETURNING revision");
  const updateKey = db.prepare("UPDATE profiles SET key_hash = ? WHERE id = ?");
  const sessionByToken = db.prepare(`
    SELECT p.id, p.revision, p.save FROM sessions s JOIN profiles p ON p.id = s.profile_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `);
  const insertSession = db.prepare("INSERT INTO sessions VALUES (?, ?, ?)");
  const deleteSession = db.prepare("DELETE FROM sessions WHERE token_hash = ?");
  const deleteOtherSessions = db.prepare("DELETE FROM sessions WHERE profile_id = ? AND token_hash <> ?");
  const deleteExpiredSessions = db.prepare("DELETE FROM sessions WHERE expires_at <= ?");

  function transaction(operation) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function activeProfile(token) {
    return token ? sessionByToken.get(hash(token), Date.now()) : undefined;
  }

  function startSession(profileId) {
    const now = Date.now();
    const token = randomBytes(32).toString("hex");
    deleteExpiredSessions.run(now);
    insertSession.run(hash(token), profileId, now + sessionAge * 1000);
    return token;
  }

  function withSession(token, profileId, operation) {
    return transaction(() => {
      const row = activeProfile(token);
      if (!row) return { error: "no_session" };
      if (row.id !== profileId) return { error: "profile_changed" };
      return operation(hash(token));
    });
  }

  return {
    session(token) {
      const row = activeProfile(token);
      return row ? publicProfile(row) : null;
    },
    create(token, save) {
      return transaction(() => {
        if (activeProfile(token)) return { error: "profile_active" };
        const { key, keyHash } = makeKey();
        const id = randomUUID();
        insertProfile.run(id, keyHash, JSON.stringify(save));
        return { profile: { id, revision: 1, save }, key, token: startSession(id) };
      });
    },
    login(token, key) {
      const lookup = keyHash(key);
      if (!lookup) return { error: "invalid_key" };
      return transaction(() => {
        const row = profileByKey.get(lookup);
        if (!row) return { error: "invalid_key" };
        if (token) deleteSession.run(hash(token));
        return { profile: publicProfile(row), token: startSession(row.id) };
      });
    },
    save(token, profileId, revision, save) {
      return withSession(token, profileId, () =>
        updateSave.get(JSON.stringify(save), profileId, revision) ?? { error: "stale_revision" });
    },
    logout(token, profileId) {
      return withSession(token, profileId, tokenHash => {
        deleteSession.run(tokenHash);
        return { ok: true };
      });
    },
    rotate(token, profileId) {
      return withSession(token, profileId, tokenHash => {
        const { key, keyHash } = makeKey();
        updateKey.run(keyHash, profileId);
        deleteOtherSessions.run(profileId, tokenHash);
        return { key };
      });
    }
  };
}
