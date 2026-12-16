import { useState, type InputHTMLAttributes } from "react";
import Icon from "./Icon";

// A password field with an eye to show what was typed. Display only: nothing is stored or logged.
export default function PasswordInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  const [show, setShow] = useState(false);
  const { className = "input", ...rest } = props;
  return (
    <div className="auth-pw">
      <input {...rest} className={className} type={show ? "text" : "password"} />
      <button type="button" className="eye" aria-label={show ? "Hide password" : "Show password"} aria-pressed={show} onClick={() => setShow(!show)}>
        <Icon name={show ? "eyeoff" : "eye"} size={20} />
      </button>
    </div>
  );
}
