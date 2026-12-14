// Màn hình đăng nhập và tạo tài khoản VIT AI với kiểm tra từng trường theo schema backend.

import { useRef, useState, type FormEvent } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { setAppLanguage } from '../i18n';
import Icon from '../components/Icon';
import BrandLogo from '../components/BrandLogo';
import { ApiValidationError, loginUser, registerUser, type AuthFieldErrors, type UserProfile } from '../services/api';
import constants from '../../../shared/constants.json';

interface Props {
  onLogin: (user: UserProfile) => void;
}

const { min_length, max_length, password_min_length, password_max_length } = constants;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validateRegisterFields(
  values: {
    full_name: string;
    email: string;
    password: string;
    confirm_password: string;
  },
  t: TFunction,
): AuthFieldErrors {
  const errors: AuthFieldErrors = {};
  const normalizedFullName = values.full_name.trim().replace(/\s+/g, ' ');
  const trimmedEmail = values.email.trim();

  if (normalizedFullName.length < min_length || normalizedFullName.length > max_length) {
    errors.full_name = t('auth.validation.fullNameLength', { min: min_length, max: max_length });
  }

  if (!trimmedEmail) {
    errors.email = t('auth.validation.emailRequired');
  } else if (!emailPattern.test(trimmedEmail)) {
    errors.email = t('auth.validation.emailInvalid');
  }

  if (values.password.length < password_min_length || values.password.length > password_max_length) {
    errors.password = t('auth.validation.passwordLength', { min: password_min_length, max: password_max_length });
  }

  if (!values.confirm_password) {
    errors.confirm_password = t('auth.validation.confirmRequired');
  } else if (values.password !== values.confirm_password) {
    errors.confirm_password = t('auth.validation.passwordMismatch');
  }

  return errors;
}

function validateLoginFields(
  email: string,
  password: string,
  t: TFunction,
): AuthFieldErrors {
  const errors: AuthFieldErrors = {};
  const trimmedEmail = email.trim();

  if (!trimmedEmail) {
    errors.email = t('auth.validation.emailRequired');
  } else if (!emailPattern.test(trimmedEmail)) {
    errors.email = t('auth.validation.emailInvalid');
  }

  if (!password) {
    errors.password = t('auth.validation.passwordRequired');
  } else if (password.length > password_max_length) {
    errors.password = t('auth.validation.passwordLength', { min: password_min_length, max: password_max_length });
  }

  return errors;
}

export default function LoginPage({ onLogin }: Props) {
  const { t, i18n } = useTranslation();
  const [isRegistering, setIsRegistering] = useState(false);
  const [fullName, setFullName] = useState('');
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
        email,
        password,
        confirm_password: confirmPassword,
      };
      const localErrors = validateRegisterFields(payload, t);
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
        setEmail(email.trim().toLowerCase());
        setPassword('');
        setConfirmPassword('');
        setShowPassword(false);
        setShowConfirmPassword(false);
        setNotice(t('auth.registerSuccess'));
      } catch (err) {
        if (err instanceof ApiValidationError && Object.keys(err.fieldErrors).length > 0) {
          setFieldErrors(err.fieldErrors);
          focusFirstInvalid(err.fieldErrors);
        } else {
          setError(err instanceof Error ? err.message : t('auth.registerFailed'));
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const localErrors = validateLoginFields(email, password, t);
    if (Object.keys(localErrors).length > 0) {
      setFieldErrors(localErrors);
      focusFirstInvalid(localErrors);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);
    try {
      const profile = await loginUser(email, password);
      onLogin(profile);
    } catch (err) {
      if (err instanceof ApiValidationError && Object.keys(err.fieldErrors).length > 0) {
        setFieldErrors(err.fieldErrors);
        focusFirstInvalid(err.fieldErrors);
      } else {
        setError(err instanceof Error ? err.message : t('auth.loginFailed'));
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
        <div className="auth-brand" style={{ justifyContent: 'space-between', width: '100%' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.625rem' }}>
            <span className="brand-mark"><BrandLogo size={26} /></span>
            <strong>VIT AI</strong>
          </span>
          <button
            type="button"
            className="icon-button language-toggle"
            aria-label={t('common.switchLanguage')}
            title={t('common.switchLanguage')}
            onClick={() => setAppLanguage(i18n.language === 'en' ? 'vi' : 'en')}
          >
            <span style={{ fontSize: '0.75rem', fontWeight: 700, letterSpacing: '0.02em' }}>
              {t('common.languageCode')}
            </span>
          </button>
        </div>

        <header className="auth-header">
          <h1 id="auth-title">{isRegistering ? t('auth.registerTitle') : t('auth.loginTitle')}</h1>
          <p>
            {isRegistering ? t('auth.registerSubtitle') : t('auth.loginSubtitle')}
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
                <label htmlFor="auth-full-name">{t('auth.fullNameLabel')}</label>
                <input
                  id="auth-full-name"
                  name="full_name"
                  type="text"
                  autoComplete="name"
                  placeholder={t('auth.fullNamePlaceholder')}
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

            <div className="auth-field">
              <label htmlFor="auth-email">{t('auth.emailLabel')}</label>
              <input
                id="auth-email"
                name="email"
                type="email"
                autoComplete="email"
                placeholder={t('auth.emailPlaceholder')}
                value={email}
                aria-invalid={!!fieldErrors.email}
                aria-describedby={fieldErrors.email ? 'err-email' : undefined}
                onChange={event => {
                  setEmail(event.target.value);
                  clearFieldError('email');
                  setError('');
                }}
                required
              />
              {fieldErrors.email && (
                <p className="field-error" id="err-email" role="alert">{fieldErrors.email}</p>
              )}
            </div>

            <div className="auth-field">
              <label htmlFor="auth-password">{t('auth.passwordLabel')}</label>
              <div className="password-input-wrap">
                <input
                  id="auth-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={isRegistering ? 'new-password' : 'current-password'}
                  placeholder={t('auth.passwordPlaceholder')}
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
                  aria-label={showPassword ? t('auth.hidePassword') : t('auth.showPassword')}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword(value => !value)}
                >
                  <Icon name={showPassword ? 'eyeOff' : 'eye'} size={18} />
                </button>
              </div>
              {isRegistering && (
                <small className="field-hint" id="hint-password">
                  {t('auth.passwordHint', { min: password_min_length })}
                </small>
              )}
              {fieldErrors.password && (
                <p className="field-error" id="err-password" role="alert">{fieldErrors.password}</p>
              )}
            </div>

            {isRegistering && (
              <div className="auth-field">
                <label htmlFor="auth-confirm-password">{t('auth.confirmPasswordLabel')}</label>
                <div className="password-input-wrap">
                  <input
                    id="auth-confirm-password"
                    name="confirm_password"
                    type={showConfirmPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder={t('auth.confirmPasswordPlaceholder')}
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
                    aria-label={showConfirmPassword ? t('auth.hideConfirmPassword') : t('auth.showConfirmPassword')}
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
                ? t('auth.submitting')
                : isRegistering
                  ? t('auth.submitRegister')
                  : t('auth.submitLogin')}
            </button>
          </fieldset>
        </form>

        <div className="auth-switch">
          <span>{isRegistering ? t('auth.haveAccount') : t('auth.noAccount')}</span>
          <button type="button" className="auth-switch-button" disabled={submitting} onClick={switchMode}>
            {isRegistering ? t('auth.switchToLogin') : t('auth.switchToRegister')}
          </button>
        </div>
      </main>
    </div>
  );
}
