-- Preview-only tables. The feature is never deployed from main.
CREATE TABLE preview_m_profiles (user_id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL, created_at BIGINT NOT NULL);
CREATE TABLE preview_m_conversations (id TEXT PRIMARY KEY, requester TEXT NOT NULL REFERENCES preview_m_profiles(user_id), recipient TEXT NOT NULL REFERENCES preview_m_profiles(user_id), pair_key TEXT NOT NULL UNIQUE, status TEXT NOT NULL CHECK(status IN ('pending','accepted','declined')), created_at BIGINT NOT NULL, requester_read BIGINT NOT NULL DEFAULT 0, recipient_read BIGINT NOT NULL DEFAULT 0);
CREATE TABLE preview_m_messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES preview_m_conversations(id), sender TEXT NOT NULL REFERENCES preview_m_profiles(user_id), body TEXT NOT NULL, article TEXT, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, client_id TEXT NOT NULL, UNIQUE(sender,client_id));
CREATE INDEX preview_m_messages_conversation_time ON preview_m_messages(conversation_id,created_at,id);
CREATE TABLE preview_m_blocks (id TEXT PRIMARY KEY, blocker TEXT NOT NULL REFERENCES preview_m_profiles(user_id), blocked TEXT NOT NULL REFERENCES preview_m_profiles(user_id), created_at BIGINT NOT NULL, UNIQUE(blocker,blocked));
CREATE TABLE preview_m_reports (id TEXT PRIMARY KEY, reporter TEXT NOT NULL REFERENCES preview_m_profiles(user_id), conversation_id TEXT NOT NULL REFERENCES preview_m_conversations(id), reason TEXT NOT NULL, created_at BIGINT NOT NULL);
CREATE TABLE preview_m_auth (user_id TEXT PRIMARY KEY REFERENCES preview_m_profiles(user_id), salt TEXT NOT NULL, password_hash TEXT NOT NULL);
CREATE TABLE preview_m_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES preview_m_profiles(user_id), csrf TEXT NOT NULL, expires_at BIGINT NOT NULL);
CREATE INDEX preview_m_sessions_expiry ON preview_m_sessions(expires_at);
CREATE TABLE preview_m_login_limits (key TEXT PRIMARY KEY, attempts INTEGER NOT NULL, window_end BIGINT NOT NULL);
