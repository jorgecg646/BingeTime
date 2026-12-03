import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { WatchedShow, PendingShow } from '../models';
import { AuthService } from './auth.service';

@Injectable({
  providedIn: 'root'
})
export class SupabaseService {
  private http = inject(HttpClient);
  private auth = inject(AuthService);
  private apiUrl = '/api/shows';

  private logFailure(operation: string, error: unknown): void {
    const status = error instanceof HttpErrorResponse ? ` (HTTP ${error.status})` : '';
    console.error(`Cloud ${operation} request failed${status}.`);
  }

  private async getHeaders(): Promise<HttpHeaders> {
    const token = await this.auth.getValidToken();
    return new HttpHeaders({
      'Content-Type': 'application/json',
      'Authorization': token ? `Bearer ${token}` : ''
    });
  }

  /**
   * Fetches all watched and pending shows for a user in a single request.
   * @param userId - ID of the authenticated user
   */
  async getAllShows(userId: string): Promise<{ watched: WatchedShow[]; pending: PendingShow[] }> {
    try {
      const res = await firstValueFrom(
        this.http.get<{ watched: WatchedShow[]; pending: PendingShow[] }>(this.apiUrl, {
          headers: await this.getHeaders()
        })
      );
      return { watched: res?.watched || [], pending: res?.pending || [] };
    } catch (error) {
      this.logFailure('loading shows', error);
      throw error;
    }
  }

  /**
   * Upserts a watched show record in Supabase.
   * @param userId - ID of the authenticated user
   * @param item - The WatchedShow object to save
   */
  async upsertWatchedShow(userId: string, item: WatchedShow): Promise<void> {
    try {
      await firstValueFrom(
        this.http.post<any>(
          this.apiUrl,
          { type: 'watched', item },
          { headers: await this.getHeaders() }
        )
      );
    } catch (error) {
      this.logFailure('saving watched show', error);
      throw error;
    }
  }

  /**
   * Deletes a watched show record from Neon via Serverless API.
   * @param userId - ID of the authenticated user
   * @param instanceId - The unique watch instance ID
   */
  async deleteWatchedShow(userId: string, instanceId: string): Promise<void> {
    try {
      await firstValueFrom(
        this.http.post<any>(
          this.apiUrl,
          { action: 'delete', type: 'watched', instanceId },
          { headers: await this.getHeaders() }
        )
      );
    } catch (error) {
      this.logFailure('deleting watched show', error);
      throw error;
    }
  }

  /**
   * Upserts a pending show record in Supabase.
   * @param userId - ID of the authenticated user
   * @param item - The PendingShow object to save
   */
  async upsertPendingShow(userId: string, item: PendingShow): Promise<void> {
    try {
      await firstValueFrom(
        this.http.post<any>(
          this.apiUrl,
          { type: 'pending', item },
          { headers: await this.getHeaders() }
        )
      );
    } catch (error) {
      this.logFailure('saving pending show', error);
      throw error;
    }
  }

  /**
   * Deletes a pending show record from Neon via Serverless API.
   * @param userId - ID of the authenticated user
   * @param pendingId - The unique pending list entry ID
   */
  async deletePendingShow(userId: string, pendingId: string): Promise<void> {
    try {
      await firstValueFrom(
        this.http.post<any>(
          this.apiUrl,
          { action: 'delete', type: 'pending', pendingId },
          { headers: await this.getHeaders() }
        )
      );
    } catch (error) {
      this.logFailure('deleting pending show', error);
      throw error;
    }
  }

  /**
   * Batch upserts watched and pending show records in a single API call per chunk.
   * @param userId - ID of the authenticated user
   * @param watched - WatchedShow items to upsert
   * @param pending - PendingShow items to upsert
   */
  async batchUpsertShows(
    userId: string,
    watched: WatchedShow[] = [],
    pending: PendingShow[] = []
  ): Promise<void> {
    if (watched.length === 0 && pending.length === 0) return;

    const CHUNK_SIZE = 100;
    try {
      const headers = await this.getHeaders();
      let wIdx = 0;
      let pIdx = 0;

      while (wIdx < watched.length || pIdx < pending.length) {
        const watchedChunk = watched.slice(wIdx, wIdx + CHUNK_SIZE);
        wIdx += watchedChunk.length;
        const remaining = CHUNK_SIZE - watchedChunk.length;
        const pendingChunk = remaining > 0 ? pending.slice(pIdx, pIdx + remaining) : [];
        pIdx += pendingChunk.length;

        await firstValueFrom(
          this.http.post<any>(
            this.apiUrl,
            { action: 'batchUpsert', watched: watchedChunk, pending: pendingChunk },
            { headers }
          )
        );
      }
    } catch (error) {
      this.logFailure('batch saving shows', error);
      throw error;
    }
  }

  /**
   * Deletes all records for a user from Supabase tables (Reset All).
   * @param userId - ID of the authenticated user
   */
  async resetAllUserData(userId: string): Promise<void> {
    try {
      await firstValueFrom(
        this.http.post<any>(
          this.apiUrl,
          { action: 'reset' },
          { headers: await this.getHeaders() }
        )
      );
    } catch (error) {
      this.logFailure('resetting user data', error);
      throw error;
    }
  }
}
