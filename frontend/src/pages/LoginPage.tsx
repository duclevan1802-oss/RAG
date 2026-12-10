// Màn hình đăng nhập và tạo tài khoản VIT AI với kiểm tra từng trường theo schema backend.

import { useRef, useState, type FormEvent } from 'react';
import Icon from '../components/Icon';
import BrandLogo from '../components/BrandLogo';
import { ApiValidationError, loginUser, registerUser, type AuthFieldErrors } from '../services/api';
import constants from '../../../shared/constants.json';

interface Props {
  onLogin: (accessToken: string) => void;
}

const { min_length, max_length, password_min_length, password_max_length } = constants;

function validateRegisterFields(values: {
  full_name: string;
  username: string;
  email: string;
  password: string;
  confirm_password: string;
}): AuthFieldErrors {
  const errors: AuthFieldErrors = {};
  const normalizedFullName = values.full_name.trim().replace(/\s+/g, ' ');
  const trimmedUsername = values.username.trim();
  const trimmedEmail = values.email.trim();

  if (normalizedFullName.length < min_length || normalizedFullName.length > max_length) {
    errors.full_name = `Họ và tên phải từ ${min_length} đến ${max_length} ký tự.`;
  }

  if (trimmedUsername.length < min_length || trimmedUsername.length > max_length) {
    errors.username = `Tên đăng nhập phải từ ${min_length} đến ${max_length} ký tự.`;
  } else if (/\s/.test(trimmedUsername)) {
    errors.username = 'Tên đăng nhập không được chứa khoảng trắng.';
  } else if (trimmedUsername.includes('@')) {
    errors.username = 'Tên đăng nhập không được chứa ký tự @.';
  }

  if (!trimmedEmail) {
    errors.email = 'Vui lòng nhập email Gmail.';
  } else if (!/^[^\s@]+@gmail\.com$/.test(trimmedEmail)) {
    errors.email = 'Email phải hợp lệ và kết thúc bằng @gmail.com viết thường.';
  }

  if (values.password.length < password_min_length || values.password.length > password_max_length) {
    errors.password = `Mật khẩu phải từ ${password_min_length} đến ${password_max_length} ký tự.`;
  }

  if (!values.confirm_password) {
    errors.confirm_password = 'Vui lòng nhập lại mật khẩu.';
  } else if (values.password !== values.confirm_password) {
    errors.confirm_password = 'Mật khẩu và xác nhận mật khẩu không khớp.';
  }

  return errors;
}

function validateLoginFields(usernameOrEmail: string, password: string): AuthFieldErrors {
  const errors: AuthFieldErrors = {};
  const trimmedIdentifier = usernameOrEmail.trim();

  if (trimmedIdentifier.length < min_length || trimmedIdentifier.length > max_length) {
    errors.username_or_email = `Tên đăng nhập hoặc email phải từ ${min_length} đến ${max_length} ký tự.`;
  } else if (/\s/.test(trimmedIdentifier)) {
    errors.username_or_email = 'Tên đăng nhập hoặc email không được chứa khoảng trắng.';
  }

  if (password.length < password_min_length || password.length > password_max_length) {
    errors.password = `Mật khẩu phải từ ${password_min_length} đến ${password_max_length} ký tự.`;
  }

  return errors;
}

export default function LoginPage({ onLogin }: Props) {
  const [isRegistering, setIsRegistering] = useState(false);
  const [usernameOrEmail, setUsernameOrEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<AuthFieldErrors>({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const formRef = useRef<HTMLFormElement>(null);

  function clearFieldError(field: string) {
    setFieldErrors(current => {
      if (!current[field]) return current;
      const next = { ...current };
      delete next[field];
      return next;
    });
  }

  function focusFirstInvalid(errors: AuthFieldErrors) {
    const firstField = Object.keys(errors)[0];
    if (!firstField || !formRef.current) return;
    formRef.current.querySelector<HTMLInputElement>(`[name="${firstField}"]`)?.focus();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;

    setError('');
    setNotice('');

    if (isRegistering) {
      const payload = {
        full_name: fullName,
        username,
        email,
        password,
        confirm_password: confirmPassword,
      };
      const localErrors = validateRegisterFields(payload);
      if (Object.keys(localErrors).length > 0) {
        setFieldErrors(localErrors);
        focusFirstInvalid(localErrors);
        return;
      }

      setFieldErrors({});
      setSubmitting(true);
      try {
        await registerUser(payload);
        setIsRegistering(false);
        setUsernameOrEmail(username.trim());
        setPassword('');
        setConfirmPassword('');
        setShowPassword(false);
        setShowConfirmPassword(false);
        setNotice('Tạo tài khoản thành công. Bạn có thể đăng nhập ngay.');
      } catch (err) {
        if (err instanceof ApiValidationError && Object.keys(err.fieldErrors).length > 0) {
          setFieldErrors(err.fieldErrors);
          focusFirstInvalid(err.fieldErrors);
        } else {
          setError(err instanceof Error ? err.message : 'Không thể tạo tài khoản.');
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const localErrors = validateLoginFields(usernameOrEmail, password);
    if (Object.keys(localErrors).length > 0) {
      setFieldErrors(localErrors);
      focusFirstInvalid(localErrors);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);
    try {
      const result = await loginUser(usernameOrEmail, password);
      onLogin(result.access_token);
    } catch (err) {
      if (err instanceof ApiValidationError && Object.keys(err.fieldErrors).length > 0) {
        setFieldErrors(err.fieldErrors);
        focusFirstInvalid(err.fieldErrors);
      } else {
        setError(err instanceof Error ? err.message : 'Không thể đăng nhập.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  function switchMode() {
    setIsRegistering(current => !current);
    setFieldErrors({});
    setError('');
    setNotice('');
    setPassword('');
    setConfirmPassword('');
    setShowPassword(false);
    setShowConfirmPassword(false);
  }

  return (
    <div className="auth-shell">
      <main className="auth-card" aria-labelledby="auth-title">
        <div className="auth-brand">
          <span className="brand-mark"><BrandLogo size={26} /></span>
          <strong>VIT AI</strong>
        </div>

        <header className="auth-header">
          <h1 id="auth-title">{isRegistering ? 'Tạo tài khoản' : 'Đăng nhập'}</h1>
          <p>
            {isRegistering
              ? 'Tạo tài khoản để quản lý kho tài liệu và lịch sử hội thoại.'
              : 'Truy cập không gian tri thức và trợ lý RAG của bạn.'}
          </p>
        </header>

        {notice && (
          <p className="auth-alert is-success" role="status">
            <Icon name="check" size={16} />
            <span>{notice}</span>
          </p>
        )}

        {error && (
          <p className="auth-alert is-error" role="alert">
            {error}
          </p>
        )}

        <form ref={formRef} className="auth-form" onSubmit={handleSubmit} noValidate>
          <fieldset className="auth-fieldset" disabled={submitting}>
            {isRegistering && (
              <div className="auth-field">
                <label htmlFor="auth-full-name">Họ và tên</label>
                <input
                  id="auth-full-name"
                  name="full_name"
                  type="text"
                  autoComplete="name"
                  placeholder="Ví dụ: Nguyễn Văn An"
                  minLength={min_length}
                  maxLength={max_length}
                  value={fullName}
                  aria-invalid={!!fieldErrors.full_name}
                  aria-describedby={fieldErrors.full_name ? 'err-full-name' : undefined}
                  onChange={event => {
                    setFullName(event.target.value);
                    clearFieldError('full_name');
                    setError('');
                  }}
                  required
                />
                {fieldErrors.full_name && (
                  <p className="field-error" id="err-full-name" role="alert">{fieldErrors.full_name}</p>
                )}
              </div>
            )}

            {isRegistering ? (
              <div className="auth-field">
                <label htmlFor="auth-username">Tên đăng nhập</label>
                <input
                  id="auth-username"
                  name="username"
                  type="text"
                  autoComplete="username"
                  placeholder="Ví dụ: nguyenvanan"
                  minLength={min_length}
                  maxLength={max_length}
                  value={username}
                  aria-invalid={!!fieldErrors.username}
                  aria-describedby={fieldErrors.username ? 'err-username' : 'hint-username'}
                  onChange={event => {
                    setUsername(event.target.value);
                    clearFieldError('username');
                    setError('');
                  }}
                  required
                />
                <small className="field-hint" id="hint-username">
                  Từ {min_length}–{max_length} ký tự, không chứa khoảng trắng hoặc ký tự @.
                </small>
                {fieldErrors.username && (
                  <p className="field-error" id="err-username" role="alert">{fieldErrors.username}</p>
                )}
              </div>
            ) : (
              <div className="auth-field">
                <label htmlFor="auth-identifier">Tên đăng nhập hoặc email</label>
                <input
                  id="auth-identifier"
                  name="username_or_email"
                  type="text"
                  autoComplete="username"
                  placeholder="Tên đăng nhập hoặc email @gmail.com"
                  minLength={min_length}
                  maxLength={max_length}
                  value={usernameOrEmail}
                  aria-invalid={!!fieldErrors.username_or_email}
                  aria-describedby={fieldErrors.username_or_email ? 'err-identifier' : undefined}
                  onChange={event => {
                    setUsernameOrEmail(event.target.value);
                    clearFieldError('username_or_email');
                    setError('');
                  }}
                  required
                />
                {fieldErrors.username_or_email && (
                  <p className="field-error" id="err-identifier" role="alert">{fieldErrors.username_or_email}</p>
                )}
              </div>
            )}

            {isRegistering && (
              <div className="auth-field">
                <label htmlFor="auth-email">Email Gmail</label>
                <input
                  id="auth-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  placeholder="tenban@gmail.com"
                  value={email}
                  aria-invalid={!!fieldErrors.email}
                  aria-describedby={fieldErrors.email ? 'err-email' : 'hint-email'}
                  onChange={event => {
                    setEmail(event.target.value);
                    clearFieldError('email');
                    setError('');
                  }}
                  required
                />
                <small className="field-hint" id="hint-email">
                  Sử dụng địa chỉ kết thúc bằng @gmail.com viết thường.
                </small>
                {fieldErrors.email && (
                  <p className="field-error" id="err-email" role="alert">{fieldErrors.email}</p>
                )}
              </div>
            )}

            <div className="auth-field">
              <label htmlFor="auth-password">Mật khẩu</label>
              <div className="password-input-wrap">
                <input
                  id="auth-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={isRegistering ? 'new-password' : 'current-password'}
                  placeholder="Nhập mật khẩu"
                  minLength={password_min_length}
                  maxLength={password_max_length}
                  value={password}
                  aria-invalid={!!fieldErrors.password}
                  aria-describedby={
                    fieldErrors.password
                      ? 'err-password'
                      : isRegistering
                        ? 'hint-password'
                        : undefined
                  }
                  onChange={event => {
                    setPassword(event.target.value);
                    clearFieldError('password');
                    if (isRegistering) clearFieldError('confirm_password');
                    setError('');
                  }}
                  required
                />
                <button
                  type="button"
                  className="icon-button password-toggle"
                  aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword(value => !value)}
                >
                  <Icon name={showPassword ? 'eyeOff' : 'eye'} size={18} />
                </button>
              </div>
              {isRegistering && (
                <small className="field-hint" id="hint-password">
                  Tối thiểu {password_min_length} ký tự.
                </small>
              )}
              {fieldErrors.password && (
                <p className="field-error" id="err-password" role="alert">{fieldErrors.password}</p>
              )}
            </div>

            {isRegistering && (
              <div className="auth-field">
                <label htmlFor="auth-confirm-password">Nhập lại mật khẩu</label>
                <div className="password-input-wrap">
                  <input
                    id="auth-confirm-password"
                    name="confirm_password"
                    type={showConfirmPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="Nhập lại mật khẩu"
                    minLength={password_min_length}
                    maxLength={password_max_length}
                    value={confirmPassword}
                    aria-invalid={!!fieldErrors.confirm_password}
                    aria-describedby={fieldErrors.confirm_password ? 'err-confirm-password' : undefined}
                    onChange={event => {
                      setConfirmPassword(event.target.value);
                      clearFieldError('confirm_password');
                      setError('');
                    }}
                    required
                  />
                  <button
                    type="button"
                    className="icon-button password-toggle"
                    aria-label={showConfirmPassword ? 'Ẩn mật khẩu xác nhận' : 'Hiện mật khẩu xác nhận'}
                    aria-pressed={showConfirmPassword}
                    onClick={() => setShowConfirmPassword(value => !value)}
                  >
                    <Icon name={showConfirmPassword ? 'eyeOff' : 'eye'} size={18} />
                  </button>
                </div>
                {fieldErrors.confirm_password && (
                  <p className="field-error" id="err-confirm-password" role="alert">
                    {fieldErrors.confirm_password}
                  </p>
                )}
              </div>
            )}

            <button className="primary auth-submit" type="submit">
              {submitting
                ? 'Đang xử lý…'
                : isRegistering
                  ? 'Tạo tài khoản'
                  : 'Đăng nhập'}
            </button>
          </fieldset>
        </form>

        <div className="auth-switch">
          <span>{isRegistering ? 'Đã có tài khoản?' : 'Chưa có tài khoản?'}</span>
          <button type="button" className="auth-switch-button" disabled={submitting} onClick={switchMode}>
            {isRegistering ? 'Đăng nhập' : 'Tạo tài khoản mới'}
          </button>
        </div>
      </main>
    </div>
  );
}
