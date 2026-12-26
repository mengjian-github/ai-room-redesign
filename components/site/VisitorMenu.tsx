"use client";
import { useRef, useState } from "react";
import { AccountAreaView, useAccount } from "../AccountArea";

export function VisitorMenu() {
  const account = useAccount();
  const panel = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState(false);
  if (account.status === "loading" || (account.status === "signed-out" && !account.signInReady)) return null;
  const active = account.status === "signed-in";
  // Signed out: the header itself carries the visible Sign in with Google
  // control (data-shipsite-google-login, rendered by AccountAreaView).
  if (!active && account.signInReady) return <AccountAreaView account={account} />;
  if (!active) return null;
  async function logout() {
    try {
      const r = await fetch("/api/auth/logout", {method:"POST", headers:{"X-Requested-With":"fetch"}});
      if (!r.ok) throw Error();
      location.reload();
    } catch { setError(true); }
  }
  return <>
    <button type="button" className="rr-cta-link" onClick={() => panel.current?.showModal()}>{active ? "Account" : "Sign in"}</button>
    <dialog ref={panel} aria-label="Room Redesign AI account">
      <h2>Room Redesign AI</h2>
      {active ? <><p>{account.user.email}</p><button type="button" onClick={logout}>Sign out</button>{error && <p role="alert">Could not sign out. Try again.</p>}</> : <>
        <p>Use Google to sign in to Room Redesign AI. Free editing stays local and needs no account.</p>
        <p>Google shares your ID, email and basic profile to identify you. Remove access in your Google Account connections.</p>
        <p><a href="/privacy/">Privacy policy</a></p>
        <AccountAreaView account={account} />
      </>}
      <form method="dialog"><button>Close</button></form>
    </dialog>
  </>;
}
