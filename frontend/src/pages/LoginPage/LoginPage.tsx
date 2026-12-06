import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useLogin } from '../../api/auth'
import { Button, Field, Input } from '../../components/ui'
import './LoginPage.css'

export function LoginPage() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const navigate = useNavigate()
  const loginMutation = useLogin()

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    try {
      await loginMutation.mutateAsync({ email, password })
      navigate('/', { replace: true })
    } catch {
      // error shown via loginMutation.error
    }
  }

  return (
    <div className="login-page">
      <div className="login-card">
        <div className="login-card__logo">
          <div className="login-card__logo-text">IGAB</div>
          <div className="login-card__subtitle">I've Got A Budget</div>
        </div>

        <form className="login-card__form" onSubmit={handleSubmit}>
          <Field label="Email">
            <Input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@example.com"
              required
              autoComplete="email"
              aria-invalid={loginMutation.isError || undefined}
              aria-describedby={loginMutation.isError ? 'login-error' : undefined}
            />
          </Field>

          <Field label="Password">
            <Input
              type="password"
              enterKeyHint="go"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              autoComplete="current-password"
              aria-invalid={loginMutation.isError || undefined}
              aria-describedby={loginMutation.isError ? 'login-error' : undefined}
            />
          </Field>

          {/* One message for the pair: which of the two was wrong is not
              something to tell a stranger. Both fields point at it. */}
          {loginMutation.isError && (
            <div id="login-error" role="alert" className="login-card__error">
              Invalid email or password.
            </div>
          )}

          <Button
            type="submit"
            variant="primary"
            className="login-card__submit"
            busy={loginMutation.isPending}
          >
            Sign in
          </Button>
        </form>
      </div>
    </div>
  )
}
