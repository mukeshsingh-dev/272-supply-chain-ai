import { useState } from "react";
import { DEMO_PASSWORD, DEMO_USERS } from "../auth/demoUsers";
import { useSession } from "../auth/session";
import { fmt } from "../api/format";

export function SignIn() {
  const session = useSession();
  const [username, setUsername] = useState("ada.admin");
  return (
    <main className="signin">
      <div className="signin-card">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">SC</div>
          <div>
            <div className="brand-name">Supply Chain Control Tower</div>
            <div className="brand-sub">CMPE 272 · enterprise platform</div>
          </div>
        </div>
        <p className="muted">
          Forecasts, stockout risk, supplier orders and hub-to-store trucks for 200 products across 6 regional hubs and 30 stores.
        </p>
        {session.error && (
          <div className="notice error" role="alert">
            {session.error}
          </div>
        )}
        {session.mode === "oidc" ? (
          <form
            className="user-pick"
            onSubmit={(event) => {
              event.preventDefault();
              session.signIn(username);
            }}
          >
            <label className="field">
              <span>Demo user</span>
              <select id="signin-user" className="input" value={username} onChange={(e) => setUsername(e.target.value)}>
                {DEMO_USERS.map((user) => (
                  <option key={user.username} value={user.username}>
                    {user.username} · {user.roles.map(fmt.status).join(", ")}
                  </option>
                ))}
              </select>
            </label>
            <p className="muted">
              Password for every demo user: <strong className="mono">{DEMO_PASSWORD}</strong>
            </p>
            <button type="submit" className="btn primary">
              Sign in
            </button>
          </form>
        ) : (
          <div className="user-pick">
            <div className="eyebrow">Demo mode · choose a user</div>
            {DEMO_USERS.map((user) => (
              <button key={user.username} type="button" className="btn" onClick={() => session.signIn(user.username)}>
                <span>
                  <strong>{user.displayName}</strong> <span className="muted mono">{user.username}</span>
                </span>
                <span className="chip accent">{user.roles.map(fmt.status).join(", ")}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
