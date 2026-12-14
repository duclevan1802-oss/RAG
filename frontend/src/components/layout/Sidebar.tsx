// Điều hướng, chọn hội thoại và hiển thị kết nối API trên desktop và điện thoại.

import { useRef, useState, useSyncExternalStore, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { setAppLanguage } from '../../i18n';
import type { Conversation } from '../../types/chat';
import type { UserProfile } from '../../services/api';
import Icon from '../Icon';
import BrandLogo from '../BrandLogo';

interface Props {
  page: 'chat' | 'documents' | 'admin';
  health: 'checking' | 'online' | 'offline';
  theme: 'light' | 'dark';
  user: UserProfile | null;
  loggingOut?: boolean;
  conversations: Conversation[];
  activeId: string | null;
  onNavigate: (page: 'chat' | 'documents' | 'admin') => void;
  onSelect: (id: string | null) => void;
  onNew: () => void;
  onDelete: (id: string | null) => void;
  onToggleTheme: (event?: MouseEvent<HTMLButtonElement>) => void;
  onLogout: () => void;
}

// Dùng cùng mốc kích thước với CSS để thay thanh bên bằng menu trên điện thoại.
const mobileLayout = window.matchMedia('(max-width: 51.25rem)');

function subscribeToLayout(onChange: () => void) {
  mobileLayout.addEventListener('change', onChange);
  return () => mobileLayout.removeEventListener('change', onChange);
}

function isMobileLayout() {
  return mobileLayout.matches;
}

function SidebarContent({
  page, health, theme, user, loggingOut,
  conversations, activeId, onNavigate, onSelect, onNew, onDelete, onToggleTheme, onLogout, onClose,
}: Props & { onClose?: () => void }) {
  const { t, i18n } = useTranslation();
  const profileDialogRef = useRef<HTMLDialogElement>(null);

  function handleToggleLanguage() {
    setAppLanguage(i18n.language === 'en' ? 'vi' : 'en');
  }

  function formatDate(iso: string) {
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return iso;
    return parsed.toLocaleDateString(i18n.language === 'en' ? 'en-US' : 'vi-VN', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  }

  return (
    <>
      <div className="sidebar-heading">
        <div className="brand">
          <span className="brand-mark"><BrandLogo size={26} /></span>
          <strong>VIT AI</strong>
        </div>
        {onClose && (
          <button className="icon-button drawer-close" type="button" aria-label={t('sidebar.closeMenu')} onClick={onClose}>
            <Icon name="close" />
          </button>
        )}
      </div>

      <button className="new-chat" type="button" onClick={onNew}>
        <Icon name="plus" size={19} /> {t('sidebar.newChat')}
      </button>

      <nav className="workspace-nav" aria-label={t('sidebar.navigation')}>
        <button
          type="button"
          className={'nav-item' + (page === 'chat' ? ' active' : '')}
          aria-current={page === 'chat' ? 'page' : undefined}
          onClick={() => onNavigate('chat')}
        >
          <Icon name="chat" size={19} /> {t('sidebar.chat')}
        </button>
        <button
          type="button"
          className={'nav-item' + (page === 'documents' ? ' active' : '')}
          aria-current={page === 'documents' ? 'page' : undefined}
          onClick={() => onNavigate('documents')}
        >
          <Icon name="folder" size={19} /> {t('sidebar.documents')}
        </button>
        {user?.role === 'admin' && (
          <button
            type="button"
            className={'nav-item' + (page === 'admin' ? ' active' : '')}
            aria-current={page === 'admin' ? 'page' : undefined}
            onClick={() => onNavigate('admin')}
          >
            <Icon name="person" size={19} /> {t('sidebar.admin')}
          </button>
        )}
      </nav>

      <section className="history-section" aria-labelledby="history-label">
        <h2 className="section-label" id="history-label">{t('sidebar.recent')}</h2>
        <div className="history">
          {conversations.map(conversation => {
            const selected = page === 'chat' && activeId === conversation.id;
            const displayTitle = conversation.id === null
              ? t('conversations.defaultTitle')
              : conversation.title;
            return (
              <div
                key={conversation.id ?? 'unsaved-draft'}
                className={'history-row' + (selected ? ' selected' : '')}
              >
                <button
                  type="button"
                  className="history-entry"
                  aria-current={selected ? 'true' : undefined}
                  title={displayTitle}
                  onClick={() => onSelect(conversation.id)}
                >
                  <Icon name="chat" size={16} />
                  <span>{displayTitle}</span>
                </button>
                <button
                  className="icon-button history-delete"
                  type="button"
                  aria-label={t('sidebar.deleteItem', { title: displayTitle })}
                  onClick={() => onDelete(conversation.id)}
                >
                  <Icon name="trash" size={16} />
                </button>
              </div>
            );
          })}
        </div>
      </section>

      <div className="sidebar-footer">
        {user && (
          <div className="sidebar-user">
            <button
              type="button"
              className="sidebar-user-info"
              aria-label={t('sidebar.viewProfile')}
              title={t('sidebar.viewProfile')}
              onClick={() => profileDialogRef.current?.showModal()}
            >
              <span className="sidebar-user-avatar" aria-hidden="true">
                <Icon name="person" size={17} />
              </span>
              <div className="sidebar-user-meta">
                <strong title={user.full_name}>{user.full_name}</strong>
                <span title={user.email}>{user.email}</span>
              </div>
            </button>
            <button
              type="button"
              className="icon-button logout-button"
              aria-label={t('sidebar.logout')}
              title={t('sidebar.logout')}
              disabled={loggingOut}
              onClick={onLogout}
            >
              <Icon name="logout" size={18} />
            </button>
          </div>
        )}
        <div className="sidebar-status-row">
          <p className={'connection-label ' + health} role="status"><i />{t(`sidebar.health.${health}`)}</p>
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <button
              type="button"
              className="icon-button language-toggle"
              aria-label={t('common.switchLanguage')}
              title={t('common.switchLanguage')}
              onClick={handleToggleLanguage}
            >
              <span style={{ fontSize: '0.75rem', fontWeight: 700, letterSpacing: '0.02em' }}>
                {t('common.languageCode')}
              </span>
            </button>
            <button
              type="button"
              className="icon-button theme-toggle"
              aria-label={theme === 'dark' ? t('sidebar.toLightTheme') : t('sidebar.toDarkTheme')}
              title={theme === 'dark' ? t('sidebar.lightThemeTitle') : t('sidebar.darkThemeTitle')}
              onClick={onToggleTheme}
            >
              <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={17} />
            </button>
          </div>
        </div>
      </div>

      {user && (
        <dialog
          ref={profileDialogRef}
          className="modal profile-modal"
          aria-labelledby="profile-modal-title"
          onClick={event => {
            if (event.target === event.currentTarget) {
              profileDialogRef.current?.close();
            }
          }}
        >
          <div className="modal-heading">
            <span className="sidebar-user-avatar" aria-hidden="true">
              <Icon name="person" size={19} />
            </span>
            <button
              type="button"
              className="icon-button"
              aria-label={t('sidebar.profile.close')}
              onClick={() => profileDialogRef.current?.close()}
            >
              <Icon name="close" size={20} />
            </button>
          </div>
          <h2 id="profile-modal-title">{t('sidebar.profile.title')}</h2>
          <dl className="profile-details">
            <div className="profile-row">
              <dt>{t('sidebar.profile.fullName')}</dt>
              <dd>{user.full_name}</dd>
            </div>
            <div className="profile-row">
              <dt>{t('sidebar.profile.email')}</dt>
              <dd>{user.email}</dd>
            </div>
            <div className="profile-row">
              <dt>{t('sidebar.profile.role')}</dt>
              <dd>{user.role === 'admin' ? t('sidebar.profile.roleAdmin') : t('sidebar.profile.roleUser')}</dd>
            </div>
            <div className="profile-row">
              <dt>{t('sidebar.profile.status')}</dt>
              <dd>{user.is_active ? t('sidebar.profile.active') : t('sidebar.profile.inactive')}</dd>
            </div>
            <div className="profile-row">
              <dt>{t('sidebar.profile.verification')}</dt>
              <dd>{user.is_verified ? t('sidebar.profile.verified') : t('sidebar.profile.unverified')}</dd>
            </div>
            <div className="profile-row">
              <dt>{t('sidebar.profile.createdAt')}</dt>
              <dd>{formatDate(user.created_at)}</dd>
            </div>
          </dl>
          <div className="modal-actions">
            <button
              type="button"
              className="secondary"
              disabled={loggingOut}
              onClick={() => {
                profileDialogRef.current?.close();
                onLogout();
              }}
            >
              {t('sidebar.logout')}
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => profileDialogRef.current?.close()}
            >
              {t('sidebar.profile.close')}
            </button>
          </div>
        </dialog>
      )}
    </>
  );
}

function MobileSidebar(props: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const drawer = useRef<HTMLDialogElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);

  function closeDrawer() {
    drawer.current?.close();
  }

  return (
    <>
      <div className="mobile-toolbar">
        <button
          type="button"
          className="icon-button menu-button"
          ref={menuButton}
          aria-label={t('sidebar.openMenu')}
          aria-controls="workspace-drawer"
          aria-expanded={open}
          onClick={() => {
            drawer.current?.showModal();
            setOpen(true);
          }}
        >
          <Icon name="menu" size={23} />
        </button>
        <div className="brand">
          <span className="brand-mark"><BrandLogo size={22} /></span>
          <strong>VIT AI</strong>
        </div>
        <button
          className="icon-button mobile-new-chat"
          type="button"
          aria-label={t('sidebar.newChat')}
          onClick={props.onNew}
        >
          <Icon name="plus" size={22} />
        </button>
      </div>
      <dialog
        className="sidebar-drawer"
        id="workspace-drawer"
        ref={drawer}
        aria-label={t('sidebar.workspace')}
        onClose={() => {
          setOpen(false);
          menuButton.current?.focus();
        }}
        onClick={event => {
          if (event.target === event.currentTarget) closeDrawer();
        }}
      >
        <div className="sidebar">
          <SidebarContent
            {...props}
            onClose={closeDrawer}
            onNew={() => {
              closeDrawer();
              props.onNew();
            }}
            onNavigate={page => {
              closeDrawer();
              props.onNavigate(page);
            }}
            onSelect={id => {
              closeDrawer();
              props.onSelect(id);
            }}
            onLogout={() => {
              closeDrawer();
              props.onLogout();
            }}
          />
        </div>
      </dialog>
    </>
  );
}

export default function Sidebar(props: Props) {
  const { t } = useTranslation();
  const isMobile = useSyncExternalStore(subscribeToLayout, isMobileLayout);

  return isMobile ? <MobileSidebar {...props} /> : (
    <aside className="sidebar" aria-label={t('sidebar.workspace')}>
      <SidebarContent {...props} />
    </aside>
  );
}
