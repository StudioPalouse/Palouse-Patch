import { useRef, useState } from "react";
import { Field, Input } from "./ui.tsx";

export const PASSWORD_MISMATCH = "Passwords don't match";

/**
 * A new password typed twice. The mismatch error appears once the person
 * leaves the confirm field or submits, not while they're still typing.
 * Call `check()` in the submit handler: it returns false, shows the error and
 * focuses the confirm field when the two differ.
 */
export function useNewPassword() {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [checked, setChecked] = useState(false);
  const confirmRef = useRef<HTMLInputElement>(null);
  const mismatch = confirm !== password;

  return {
    password,
    check() {
      setChecked(true);
      if (mismatch) confirmRef.current?.focus();
      return !mismatch;
    },
    reset() {
      setPassword("");
      setConfirm("");
      setChecked(false);
    },
    fields: (label = "Password") => (
      <>
        <Field label={label} hint="At least 10 characters">
          <Input type="password" required minLength={10} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Field label={`Confirm ${label.toLowerCase()}`} error={checked && confirm && mismatch ? PASSWORD_MISMATCH : undefined}>
          <Input
            ref={confirmRef}
            type="password"
            required
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            onBlur={() => confirm && setChecked(true)}
          />
        </Field>
      </>
    ),
  };
}
