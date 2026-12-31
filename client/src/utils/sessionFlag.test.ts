import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '../store/authStore';
import { clearSessionFlag, hasSessionFlag, SESSION_FLAG_COOKIE } from './sessionFlag';
import { handleUnauthorizedSession, sessionLocation, installUnauthorizedSessionListener } from './unauthorizedSession';

function wipeCookies() {
  document.cookie.split(';').forEach((c) => {
    const name = c.split('=')[0].trim();
    if (name) document.cookie = `${name}=; Max-Age=0; path=/`;
  });
}

describe('session flag cookie', () => {
  beforeEach(wipeCookies);
  afterEach(() => {
    wipeCookies();
    vi.restoreAllMocks();
  });

  it('is absent when no cookie is set', () => {
    expect(hasSessionFlag()).toBe(false);
  });

  it('is present when the server cookie is set among others', () => {
    document.cookie = 'theme=dark; path=/';
    document.cookie = `${SESSION_FLAG_COOKIE}=1; path=/`;
    expect(hasSessionFlag()).toBe(true);
  });

  it('does not match a cookie whose name merely ends with the flag name', () => {
    document.cookie = `not_${SESSION_FLAG_COOKIE}=1; path=/`;
    expect(hasSessionFlag()).toBe(false);
  });

  it('clearSessionFlag removes it', () => {
    document.cookie = `${SESSION_FLAG_COOKIE}=1; path=/`;
    clearSessionFlag();
    expect(hasSessionFlag()).toBe(false);
  });

  it('a 401 handled by the unauthorized listener drops the stale flag', () => {
    vi.spyOn(sessionLocation, 'get').mockImplementation(() => ({
      pathname: '/login',
      assign: vi.fn(),
    }));
    useAuthStore.setState({ user: null, isAuthenticated: true, activeWorkspace: null, workspaces: [] });
    document.cookie = `${SESSION_FLAG_COOKIE}=1; path=/`;

    handleUnauthorizedSession();

    expect(hasSessionFlag()).toBe(false);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });
});

describe("unauthorizedSession", () => {
const user = {
  id: 'u1',
  name: 'Test User',
  email: 'test@example.com',
  isSuperAdmin: false,
};

describe('unauthorized session', () => {
  const assign = vi.fn();

  beforeEach(() => {
    assign.mockClear();
    // jsdom will not navigate and Location.assign cannot be replaced.
    // The handler still reads pathname from the real location object.
    vi.spyOn(sessionLocation, 'get').mockImplementation(() => ({
      pathname: window.location.pathname,
      assign,
    }));
    installUnauthorizedSessionListener();
    useAuthStore.setState({
      user,
      isAuthenticated: true,
      activeWorkspace: null,
      workspaces: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.history.pushState({}, '', '/');
  });

  it('clears the auth user and navigates to /login when unauthorized on /', () => {
    window.history.pushState({}, '', '/');

    window.dispatchEvent(new CustomEvent('unauthorized'));

    expect(window.location.pathname).toBe('/');
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('/login');
  });

  it('stays on an invite link: it has a signed-out page of its own (INVITE-SIGNUP)', () => {
    const assign = vi.fn();
    const spy = vi.spyOn(sessionLocation, 'get').mockReturnValue({ pathname: '/invite/tok', assign });
    try {
      handleUnauthorizedSession();
      expect(assign).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  });

  it('does not navigate again when unauthorized on /login', () => {
    window.history.pushState({}, '', '/login');

    window.dispatchEvent(new CustomEvent('unauthorized'));

    expect(window.location.pathname).toBe('/login');
    expect(assign).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });
});
});
