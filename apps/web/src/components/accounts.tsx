import { useCallback, useEffect, useState } from "react";
import type { AdminApi, ListenerAccount } from "../api";

const when = (sqlTime: string | null) => (sqlTime ? new Date(`${sqlTime.replace(" ", "T")}Z`).toLocaleDateString() : "never");

/**
 * Listener accounts for a station where people sign in. Changes here save
 * straight away; they don't wait for the save bar.
 */
export function AccountsCard({ admin }: { admin: AdminApi }) {
  const [items, setItems] = useState<ListenerAccount[] | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [resetting, setResetting] = useState<number | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const load = useCallback(() => void admin.users().then((r) => setItems(r.items)).catch(() => setItems([])), [admin]);
  useEffect(load, [load]);

  const run = async (fn: () => Promise<string>) => {
    try {
      setMessage({ ok: true, text: await fn() });
      load();
    } catch (err) {
      setMessage({ ok: false, text: (err as Error).message });
    }
  };

  return (
    <div className="card" style={{ marginTop: 0, marginBottom: "1rem" }}>
      <div className="label">Accounts</div>
      {items && !items.length && <p className="muted" style={{ margin: ".3rem 0 0" }}>No accounts yet. You can always sign in yourself as <code>admin</code> with the admin password.</p>}
      {!!items?.length && (
        <ul className="history" style={{ marginBottom: ".8rem", listStyle: "none", paddingLeft: 0 }}>
          {items.map((u) => (
            <li key={u.id}>
              {resetting === u.id ? (
                <form
                  className="row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void run(async () => {
                      await admin.setUserPassword(u.id, newPassword);
                      setResetting(null);
                      setNewPassword("");
                      return `New password set for ${u.username}. They'll need to sign in again.`;
                    });
                  }}
                >
                  <span style={{ flex: "0 0 auto" }}>{u.username}</span>
                  <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="New password" aria-label={`New password for ${u.username}`} autoComplete="new-password" autoFocus required minLength={6} />
                  <button className="primary" style={{ flex: "0 0 auto" }}>Save</button>
                  <button type="button" style={{ flex: "0 0 auto" }} onClick={() => setResetting(null)}>Cancel</button>
                </form>
              ) : (
                <div className="row">
                  <span style={{ flex: "1 1 auto" }}>
                    {u.username} <span className="muted">· last listened {when(u.lastSeenAt)}</span>
                  </span>
                  <button style={{ flex: "0 0 auto" }} onClick={() => { setResetting(u.id); setNewPassword(""); }}>New password</button>
                  <button
                    style={{ flex: "0 0 auto" }}
                    onClick={() => {
                      if (confirm(`Delete ${u.username}? They'll be signed out straight away.`)) void run(async () => (await admin.deleteUser(u.id), `Deleted ${u.username}.`));
                    }}
                  >
                    Delete
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const u = await admin.addUser(username, password);
            setUsername("");
            setPassword("");
            return `Added ${u.username}. Send them the player link with their username and password.`;
          });
        }}
      >
        <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Username" aria-label="New username" autoComplete="off" autoCapitalize="none" required />
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password (6+ characters)" aria-label="New password" autoComplete="new-password" required minLength={6} />
        <button style={{ flex: "0 0 auto" }}>Add account</button>
      </form>
      {message && <div className={`status ${message.ok ? "ok" : "bad"}`}>{message.text}</div>}
    </div>
  );
}
