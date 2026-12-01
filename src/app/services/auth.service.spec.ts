import { TestBed } from '@angular/core/testing';
import { User } from 'gotrue-js';
import { AuthService } from './auth.service';

describe('AuthService', () => {
  let service: AuthService;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: [AuthService] });
    service = TestBed.inject(AuthService);
  });

  it('derives login state and display name from the current user', () => {
    expect(service.isLoggedIn()).toBeFalse();
    expect(service.displayName()).toBe('');

    const user = Object.assign(Object.create(User.prototype), {
      user_metadata: { full_name: 'Jorge' },
      email: 'jorge@example.com'
    }) as User;
    service.user.set(user);

    expect(service.isLoggedIn()).toBeTrue();
    expect(service.displayName()).toBe('Jorge');
    expect(service.email()).toBe('jorge@example.com');
  });

  it('does not repeatedly refresh when token expires_at appears stale due to clock skew', async () => {
    const expiredTs = Date.now() - 60_000;
    const jwtSpy = jasmine.createSpy('jwt').and.returnValue(Promise.resolve('new-token'));
    const user = Object.assign(Object.create(User.prototype), {
      id: 'user-1',
      email: 'jorge@example.com',
      token: {
        access_token: 'initial-token',
        refresh_token: 'refresh-123',
        expires_at: expiredTs
      },
      jwt: jwtSpy
    }) as User;

    spyOn((service as any).auth, 'currentUser').and.returnValue(user);
    service.user.set(user);

    const first = await service.getValidToken();
    const second = await service.getValidToken();

    expect(first).toBe('initial-token');
    expect(second).toBe('initial-token');
    expect(jwtSpy).toHaveBeenCalledTimes(1);
  });
});
