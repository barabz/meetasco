/** The same rules the server enforces (backend/auth.py password_problems). */
export function passwordRules(pw: string, username: string, minLen: number) {
  return [
    { key: 'len', label: `At least ${minLen} characters`, ok: pw.length >= minLen },
    { key: 'lower', label: 'A lowercase letter', ok: /[a-z]/.test(pw) },
    { key: 'upper', label: 'An uppercase letter', ok: /[A-Z]/.test(pw) },
    { key: 'num', label: 'A number', ok: /\d/.test(pw) },
    { key: 'sym', label: 'A symbol (! @ # $ % …)', ok: /[^A-Za-z0-9\s]/.test(pw) },
    { key: 'user', label: 'Doesn’t contain your username', ok: !(username.length >= 3 && pw.toLowerCase().includes(username.toLowerCase())) },
  ];
}

