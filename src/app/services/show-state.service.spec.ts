import { TestBed } from '@angular/core/testing';
import { signal, WritableSignal } from '@angular/core';
import { of } from 'rxjs';
import { TVShow } from '../models';
import { AuthService } from './auth.service';
import { ShowStateService } from './show-state.service';
import { SupabaseService } from './supabase.service';
import { TmdbService } from './tmdb.service';

describe('ShowStateService', () => {
  let service: ShowStateService;
  let authUser: WritableSignal<{ id: string } | null>;
  let getAllShows: jasmine.Spy;
  let batchUpsertShows: jasmine.Spy;

  beforeEach(() => {
    localStorage.clear();
    authUser = signal<{ id: string } | null>(null);
    getAllShows = jasmine.createSpy('getAllShows');
    batchUpsertShows = jasmine.createSpy('batchUpsertShows').and.returnValue(Promise.resolve());
  });

  function createService(tmdbOverrides: Partial<TmdbService> = {}): void {
    TestBed.configureTestingModule({
      providers: [
        ShowStateService,
        { provide: TmdbService, useValue: { searchShows: () => of([]), ...tmdbOverrides } },
        {
          provide: AuthService,
          useValue: { isRestoringSession: signal(false), user: authUser }
        },
        { provide: SupabaseService, useValue: { getAllShows, batchUpsertShows } }
      ]
    });
    service = TestBed.inject(ShowStateService);
  }

  it('adds a watched show, calculates its episodes and persists the watchlist', () => {
    const show: TVShow = {
      id: 10,
      name: 'Example',
      poster_path: null,
      first_air_date: '2020-01-01',
      number_of_seasons: 2,
      episode_run_time: 30,
      rating: 8,
      seasons: [
        { season_number: 1, episode_count: 8 },
        { season_number: 2, episode_count: 10 }
      ]
    };
    createService();

    service.addWatchedShow(show, 2);

    expect(service.watchedShows().length).toBe(1);
    expect(service.watchedShows()[0].episodesWatched).toBe(18);
    expect(service.watchedShows()[0].totalMinutes).toBe(540);
    expect(JSON.parse(localStorage.getItem('watchedShows') || '[]')).toEqual(service.watchedShows());
  });

  it('removes a show from the pending list when it becomes watched', () => {
    const show: TVShow = {
      id: 10,
      name: 'Example',
      poster_path: null,
      first_air_date: '2020-01-01',
      number_of_seasons: 1,
      episode_run_time: 30,
      rating: 8,
      seasons: [{ season_number: 1, episode_count: 8 }]
    };
    localStorage.setItem('pendingShows', JSON.stringify([
      { id: '10_p_1', show, addedAt: 1 }
    ]));
    createService();

    service.addWatchedShow(show, 1);

    expect(service.pendingShows()).toEqual([]);
    expect(JSON.parse(localStorage.getItem('pendingShows') || '[]')).toEqual([]);
  });

  it('recovers from malformed persisted watchlist data', () => {
    localStorage.setItem('watchedShows', '{malformed');
    createService();

    expect(service.watchedShows()).toEqual([]);
  });

  it('keeps local shows and shows a safe notice when cloud loading fails', async () => {
    const show: TVShow = {
      id: 10,
      name: 'Example',
      poster_path: null,
      first_air_date: '2020-01-01',
      number_of_seasons: 1,
      episode_run_time: 30,
      rating: 8,
      seasons: [{ season_number: 1, episode_count: 8 }]
    };
    const watched = {
      instanceId: '10_1700000000000_abc',
      show,
      seasonsWatched: 1,
      totalMinutes: 240,
      episodesWatched: 8,
      userRating: 0,
      addedAt: 1700000000000
    };
    localStorage.setItem('watchedShows', JSON.stringify([watched]));
    getAllShows.and.returnValue(Promise.reject(new Error('private response body')));
    spyOn(console, 'error');
    createService();
    authUser.set({ id: 'user-1' });
    TestBed.flushEffects();
    await Promise.resolve();
    await Promise.resolve();

    expect(service.watchedShows()).toEqual([watched]);
    expect(service.syncError()).toContain('still available in this browser');
    expect(service.syncError()).not.toContain('private response body');
    expect(console.error).toHaveBeenCalledWith(
      'Cloud sync failed while loading your show list.'
    );
  });

  it('does not reload cloud shows when auth user object updates with the same id', async () => {
    getAllShows.and.returnValue(Promise.resolve({ watched: [], pending: [] }));
    createService();

    authUser.set({ id: 'user-1' });
    TestBed.flushEffects();
    await Promise.resolve();
    expect(getAllShows).toHaveBeenCalledTimes(1);

    // Simulate token refresh replacing the User object reference for the same user id
    authUser.set({ id: 'user-1' });
    TestBed.flushEffects();
    await Promise.resolve();
    expect(getAllShows).toHaveBeenCalledTimes(1);

    // Logging out and logging back in with the same id should reload
    authUser.set(null);
    TestBed.flushEffects();
    authUser.set({ id: 'user-1' });
    TestBed.flushEffects();
    await Promise.resolve();
    expect(getAllShows).toHaveBeenCalledTimes(2);
  });

  it('treats a persisted season with a past air_date as aired even if is_aired was false', () => {
    const show: TVShow = {
      id: 42,
      name: 'MobLand',
      poster_path: null,
      first_air_date: '2025-01-01',
      number_of_seasons: 2,
      episode_run_time: 45,
      rating: 8.7,
      seasons: [
        { season_number: 1, episode_count: 10, air_date: '2025-01-01', is_aired: true },
        { season_number: 2, episode_count: 10, air_date: '2026-01-01', is_aired: false }
      ]
    };
    createService();

    expect(service.getMaxAiredSeasons(show)).toBe(2);
  });

  it('syncs fresh TMDB seasons when opening details so new seasons can be incremented', () => {
    const staleShow: TVShow = {
      id: 42,
      name: 'MobLand',
      poster_path: null,
      first_air_date: '2025-01-01',
      number_of_seasons: 1,
      episode_run_time: 45,
      rating: 8.7,
      status: 'Returning Series',
      seasons: [
        { season_number: 1, episode_count: 10, air_date: '2025-01-01', is_aired: true }
      ]
    };
    const freshShow: TVShow = {
      ...staleShow,
      number_of_seasons: 3,
      seasons: [
        { season_number: 1, episode_count: 10, air_date: '2025-01-01', is_aired: true },
        { season_number: 2, episode_count: 10, air_date: '2026-01-01', is_aired: true },
        { season_number: 3, episode_count: 10, air_date: '2027-05-01', is_aired: false }
      ]
    };
    createService({ getShowDetails: () => of(freshShow) });
    service.addWatchedShow(staleShow, 1);

    service.openDetails(staleShow);

    const updatedItem = service.watchedShows()[0];
    expect(updatedItem.show.number_of_seasons).toBe(3);
    expect(service.getMaxAiredSeasons(updatedItem.show)).toBe(2);

    service.changeSeason(updatedItem, 1);
    expect(service.watchedShows()[0].seasonsWatched).toBe(2);
    expect(service.watchedShows()[0].episodesWatched).toBe(20);
  });

  it('refreshes ongoing watched shows metadata and skips ended shows', () => {
    const ongoingShow: TVShow = {
      id: 42,
      name: 'MobLand',
      poster_path: null,
      first_air_date: '2025-01-01',
      number_of_seasons: 1,
      episode_run_time: 45,
      rating: 8.7,
      status: 'Returning Series',
      seasons: [{ season_number: 1, episode_count: 10, air_date: '2025-01-01', is_aired: true }]
    };
    const endedShow: TVShow = {
      id: 99,
      name: 'Finished Show',
      poster_path: null,
      first_air_date: '2018-01-01',
      number_of_seasons: 2,
      episode_run_time: 40,
      rating: 8.0,
      status: 'Ended',
      seasons: [
        { season_number: 1, episode_count: 8, air_date: '2018-01-01', is_aired: true },
        { season_number: 2, episode_count: 8, air_date: '2019-01-01', is_aired: true }
      ]
    };
    const freshOngoing: TVShow = {
      ...ongoingShow,
      number_of_seasons: 2,
      seasons: [
        { season_number: 1, episode_count: 10, air_date: '2025-01-01', is_aired: true },
        { season_number: 2, episode_count: 8, air_date: '2026-02-01', is_aired: true }
      ]
    };
    const getShowDetails = jasmine.createSpy('getShowDetails').and.returnValue(of(freshOngoing));
    createService({ getShowDetails });
    service.addWatchedShow(ongoingShow, 1);
    service.addWatchedShow(endedShow, 2);

    service.refreshOngoingShowsMetadata();

    expect(getShowDetails).toHaveBeenCalledTimes(1);
    expect(getShowDetails).toHaveBeenCalledWith(42);
    const mobland = service.watchedShows().find(w => w.show.id === 42)!;
    expect(mobland.show.number_of_seasons).toBe(2);
    expect(service.getMaxAiredSeasons(mobland.show)).toBe(2);
  });

  it('slims heavy TMDB fields before storing watched and pending shows in localStorage', () => {
    const heavyShow: TVShow = {
      id: 77,
      name: 'Heavy Show',
      poster_path: '/poster.jpg',
      first_air_date: '2022-01-01',
      number_of_seasons: 1,
      episode_run_time: 50,
      rating: 8.5,
      genres: ['Drama'],
      status: 'Ended',
      seasons: [{ season_number: 1, episode_count: 10, air_date: '2022-01-01', is_aired: true }],
      summary: 'Large overview text',
      cast: [{ id: 1, name: 'Actor', character: 'Lead', profile_path: null }],
      networks: [{ id: 2, name: 'HBO', logo_path: null }],
      watch_providers: [{ provider_id: 8, provider_name: 'Netflix', logo_path: '/nf.jpg' }],
      all_watch_providers: { ES: [{ provider_id: 8, provider_name: 'Netflix', logo_path: '/nf.jpg' }] },
      recommendations: [],
      reviews: [],
      videos: []
    };
    createService();

    service.addWatchedShow(heavyShow, 1);
    service.addToPending(heavyShow);

    const storedWatched = JSON.parse(localStorage.getItem('watchedShows') || '[]')[0];
    const storedPending = JSON.parse(localStorage.getItem('pendingShows') || '[]')[0];

    for (const stored of [storedWatched.show, storedPending.show]) {
      expect(stored.name).toBe('Heavy Show');
      expect(stored.genres).toEqual(['Drama']);
      expect(stored.summary).toBeUndefined();
      expect(stored.cast).toBeUndefined();
      expect(stored.networks).toBeUndefined();
      expect(stored.watch_providers).toBeUndefined();
      expect(stored.all_watch_providers).toBeUndefined();
      expect(stored.recommendations).toBeUndefined();
      expect(stored.reviews).toBeUndefined();
      expect(stored.videos).toBeUndefined();
    }
  });

  it('migrates local watched and pending shows on first login using a single batchUpsertShows call', async () => {
    const show: TVShow = {
      id: 10,
      name: 'Example',
      poster_path: null,
      first_air_date: '2020-01-01',
      number_of_seasons: 1,
      episode_run_time: 30,
      rating: 8,
      seasons: [{ season_number: 1, episode_count: 8 }]
    };
    const localWatched = [{
      instanceId: '10_1700000000000_abc',
      show,
      seasonsWatched: 1,
      totalMinutes: 240,
      episodesWatched: 8,
      userRating: 0,
      addedAt: 1700000000000
    }];
    const localPending = [{
      id: '11_p_1',
      show: { ...show, id: 11, name: 'Pending' },
      addedAt: 1700000001000
    }];
    localStorage.setItem('watchedShows', JSON.stringify(localWatched));
    localStorage.setItem('pendingShows', JSON.stringify(localPending));
    getAllShows.and.returnValue(Promise.resolve({ watched: [], pending: [] }));

    createService();
    authUser.set({ id: 'user-1' });
    TestBed.flushEffects();
    await Promise.resolve();
    await Promise.resolve();

    expect(batchUpsertShows).toHaveBeenCalledTimes(1);
    expect(batchUpsertShows).toHaveBeenCalledWith('user-1', localWatched, localPending);
  });
});
