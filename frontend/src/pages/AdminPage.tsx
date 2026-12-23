// Trang quản trị hệ thống: thống kê và quản lý vai trò/trạng thái người dùng (chỉ dành cho admin).

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../components/Icon';
import RagasLivePanel from '../components/admin/RagasLivePanel';
import {
  getAdminStats,
  getAdminUsers,
  updateAdminUserRole,
  updateAdminUserStatus,
  type AdminStats,
  type UserProfile,
} from '../services/api';

interface Props {
  currentUserId: string;
}

export default function AdminPage({ currentUserId }: Props) {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<'users' | 'ragas'>('users');
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [error, setError] = useState('');
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  async function loadAdminData(keyword?: string) {
    setStatus('loading');
    setError('');
    try {
      const [statsData, usersData] = await Promise.all([
        getAdminStats(),
        getAdminUsers(keyword),
      ]);
      setStats(statsData);
      setUsers(usersData.users);
      setStatus('loaded');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.loadFailed'));
      setStatus('error');
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadAdminData(search);
    }, search ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [search]);

  async function handleToggleActive(target: UserProfile) {
    if (busyUserId) return;
    setBusyUserId(target.id);
    setError('');
    try {
      const updated = await updateAdminUserStatus(target.id, !target.is_active);
      setUsers(current => current.map(item => (item.id === updated.id ? updated : item)));
      const refreshedStats = await getAdminStats();
      setStats(refreshedStats);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.updateFailed'));
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleToggleRole(target: UserProfile) {
    if (busyUserId) return;
    setBusyUserId(target.id);
    setError('');
    try {
      const nextRole = target.role === 'admin' ? 'user' : 'admin';
      const updated = await updateAdminUserRole(target.id, nextRole);
      setUsers(current => current.map(item => (item.id === updated.id ? updated : item)));
      const refreshedStats = await getAdminStats();
      setStats(refreshedStats);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('admin.updateFailed'));
    } finally {
      setBusyUserId(null);
    }
  }

  return (
    <section className="documents-page admin-page">
      <header className="topbar">
        <div className="topbar-title">
          <span className="page-icon"><Icon name="person" size={19} /></span>
          <h1>{t('admin.title')}</h1>
        </div>
      </header>

      <div className="page-content">
        <div className="collection-intro">
          <span className="folder-icon"><Icon name="layers" size={26} /></span>
          <div className="page-intro">
            <h2>{t('admin.heading')}</h2>
            <p>{t('admin.subtitle')}</p>
          </div>
        </div>

        <div className="admin-tabs" role="tablist" aria-label={t('admin.title')}>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'users'}
            className={`admin-tab-btn${activeTab === 'users' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('users')}
          >
            <Icon name="person" size={16} />
            <span>{t('admin.tabs.users')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'ragas'}
            className={`admin-tab-btn${activeTab === 'ragas' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('ragas')}
          >
            <Icon name="spark" size={16} />
            <span>{t('admin.tabs.ragasLive')}</span>
          </button>
        </div>

        {activeTab === 'ragas' ? (
          <RagasLivePanel />
        ) : (
          <>
        {error && <p className="error" role="alert">{error}</p>}

        {stats && (
          <div className="admin-stats-grid">
            <div className="admin-stat-card">
              <div className="admin-stat-head">
                <span>{t('admin.stats.totalUsers')}</span>
                <span className="admin-stat-icon"><Icon name="person" size={16} /></span>
              </div>
              <strong>{stats.total_users}</strong>
            </div>
            <div className="admin-stat-card">
              <div className="admin-stat-head">
                <span>{t('admin.stats.activeUsers')}</span>
                <span className="admin-stat-icon is-success"><Icon name="check" size={16} /></span>
              </div>
              <strong>{stats.active_users}</strong>
            </div>
            <div className="admin-stat-card">
              <div className="admin-stat-head">
                <span>{t('admin.stats.totalDocuments')}</span>
                <span className="admin-stat-icon"><Icon name="file" size={16} /></span>
              </div>
              <strong>{stats.total_documents}</strong>
            </div>
            <div className="admin-stat-card">
              <div className="admin-stat-head">
                <span>{t('admin.stats.totalConversations')}</span>
                <span className="admin-stat-icon"><Icon name="chat" size={16} /></span>
              </div>
              <strong>{stats.total_conversations}</strong>
            </div>
          </div>
        )}

        <div className="admin-toolbar">
          <label className="search-box">
            <Icon name="search" size={18} />
            <span className="sr-only">{t('admin.searchPlaceholder')}</span>
            <input
              type="search"
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder={t('admin.searchPlaceholder')}
            />
          </label>
        </div>

        {status === 'loading' ? (
          <div className="chat-load-state" role="status">
            <span className="status-spinner" />
            <p>{t('admin.loading')}</p>
          </div>
        ) : status === 'error' ? (
          <div className="chat-load-state">
            <p role="alert">{error || t('admin.loadFailed')}</p>
            <button type="button" className="secondary" onClick={() => void loadAdminData(search)}>
              {t('common.retry')}
            </button>
          </div>
        ) : users.length === 0 ? (
          <div className="empty-docs">
            <p>{t('admin.emptyUsers')}</p>
          </div>
        ) : (
          <div className="table-scroll admin-table-wrap">
            <table className="admin-table" aria-label={t('admin.table.aria')}>
              <thead>
                <tr>
                  <th scope="col">{t('admin.table.user')}</th>
                  <th scope="col">{t('admin.table.role')}</th>
                  <th scope="col">{t('admin.table.status')}</th>
                  <th scope="col">{t('admin.table.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {users.map(item => {
                  const isSelf = item.id === currentUserId;
                  const busy = busyUserId === item.id;
                  return (
                    <tr key={item.id}>
                      <td className="admin-user-td">
                        <div className="admin-user-cell">
                          <strong>
                            <span>{item.full_name}</span>
                            {isSelf && <span className="admin-self-badge">{t('admin.youBadge')}</span>}
                          </strong>
                          <small>{item.email}</small>
                        </div>
                      </td>
                      <td>
                        <span className={`status ${item.role === 'admin' ? 'ready' : 'uploaded'}`}>
                          <i aria-hidden="true" />
                          {item.role === 'admin' ? t('sidebar.profile.roleAdmin') : t('sidebar.profile.roleUser')}
                        </span>
                      </td>
                      <td>
                        <span className={`status ${item.is_active ? 'ready' : 'failed'}`}>
                          <i aria-hidden="true" />
                          {item.is_active ? t('sidebar.profile.active') : t('sidebar.profile.inactive')}
                        </span>
                      </td>
                      <td className="admin-actions-td">
                        <div className="admin-row-actions">
                          <button
                            type="button"
                            className="secondary admin-action-btn"
                            disabled={busy || (isSelf && item.role === 'admin')}
                            onClick={() => void handleToggleRole(item)}
                          >
                            {item.role === 'admin' ? t('admin.table.makeUser') : t('admin.table.makeAdmin')}
                          </button>
                          <button
                            type="button"
                            className={`secondary admin-action-btn${item.is_active ? ' is-danger' : ''}`}
                            disabled={busy || (isSelf && item.is_active)}
                            onClick={() => void handleToggleActive(item)}
                          >
                            {item.is_active ? t('admin.table.lock') : t('admin.table.unlock')}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
          </>
        )}
      </div>
    </section>
  );
}
