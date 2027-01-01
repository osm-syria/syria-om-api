import {
  keepPreviousData,
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryKey,
  type UseQueryOptions,
} from '@tanstack/react-query';
import type {FeatureCollection} from 'geojson';
import {useEffect} from 'react';
import {addDays, zonedDayStart} from '../i18n/time';
import type {Period} from '../stats/period';
import {api} from './client';
import type {
  ActivityEvent,
  ActivityType,
  DeviceVersions,
  FeedbackConversation,
  FeedbackMessage,
  FeedbackReply,
  LivePosition,
  NotificationAudience,
  NotificationBody,
  NotificationFilterSet,
  NotificationOptions,
  NotificationReach,
  NotificationRules,
  SentNotification,
  MapState,
  Order,
  Page,
  PasswordResult,
  Profile,
  RoadReport,
  RoadReportAnswer,
  RoadReportStats,
  Session,
  SessionDetail,
  Stats,
  SyncBatch,
  TrackPoint,
  User,
  UserDetail,
  UserStatus,
  Role,
} from './types';

export interface Paging {
  page: number; // 1-based
  pageSize: number;
}

const paging = ({page, pageSize}: Paging) => ({limit: pageSize, offset: (page - 1) * pageSize});

export interface UserFilters extends Paging {
  q: string;
  /** Users with a device on this release, or on one older than versionBefore. */
  version: string;
  versionBefore: string;
  sort: string;
  order: Order;
}

export interface SessionFilters extends Paging {
  userId: string;
  status: string;
  from: string; // yyyy-mm-dd in the selected time zone
  to: string;
  tz: string;
  sort: string;
  order: Order;
}

export interface ActivityFilters extends Paging {
  userId: string;
  type: string;
  from: string;
  to: string;
  tz: string;
}

export interface RoadReportFilters extends Paging {
  type: string;
  status: string;
  from: string;
  to: string;
  tz: string;
}

export interface SyncFilters extends Paging {
  userId: string;
}

/** A yyyy-mm-dd day as the instant it starts in the zone; `endOfDay` gives the start of the next day. */
function dayIso(day: string, tz: string, endOfDay = false): string | undefined {
  if (!day) return undefined;
  return zonedDayStart(endOfDay ? addDays(day, 1) : day, tz);
}

// Query factories: one place for each key and fetcher, reused by hooks, prefetching and invalidation.
export const q = {
  me: () => queryOptions({queryKey: ['me'], queryFn: () => api<Profile>('/admin/me'), staleTime: 5 * 60_000}),
  stats: (days: Period) => queryOptions({queryKey: ['stats', days], queryFn: () => api<Stats>('/admin/stats', {query: {days}})}),
  maps: () => queryOptions({queryKey: ['maps'], queryFn: () => api<MapState>('/admin/maps')}),
  notificationOptions: () =>
    queryOptions({
      queryKey: ['notificationOptions'],
      queryFn: () => api<NotificationOptions>('/admin/notifications/options'),
      staleTime: Infinity,
    }),
  notifications: (f: Paging) =>
    queryOptions({
      queryKey: ['notifications', f],
      queryFn: ({signal}) => api<Page<SentNotification>>('/admin/notifications', {signal, query: paging(f)}),
    }),
  notificationReach: (audience: NotificationAudience) =>
    queryOptions({
      queryKey: ['notificationReach', audience],
      queryFn: ({signal}) =>
        api<NotificationReach>('/admin/notifications/reach', {method: 'POST', signal, body: JSON.stringify({audience})}),
    }),
  notificationFilters: () =>
    queryOptions({
      queryKey: ['notificationFilters'],
      queryFn: () => api<NotificationFilterSet[]>('/admin/notification-filters'),
    }),
  feedback: () =>
    queryOptions({
      queryKey: ['feedback'],
      queryFn: ({signal}) => api<Page<FeedbackConversation>>('/admin/feedback', {signal, query: {limit: 200}}),
      refetchInterval: 15_000,
    }),
  feedbackUnseen: () =>
    queryOptions({
      queryKey: ['feedbackUnseen'],
      queryFn: () => api<{messages: number; conversations: number}>('/admin/feedback/unseen'),
      refetchInterval: 30_000,
    }),
  feedbackConversation: (userId: string) =>
    queryOptions({
      queryKey: ['feedback', userId],
      queryFn: ({signal}) =>
        api<{user: {id: string; phone: string | null; name: string | null}; messages: FeedbackMessage[]}>(
          `/admin/feedback/${userId}`,
          {signal},
        ),
      refetchInterval: 10_000,
    }),
  deviceVersions: () =>
    queryOptions({queryKey: ['deviceVersions'], queryFn: () => api<DeviceVersions>('/admin/devices/versions')}),
  users: (f: UserFilters) =>
    queryOptions({
      queryKey: ['users', f],
      queryFn: ({signal}) =>
        api<Page<User>>('/admin/users', {
          signal,
          query: {
            q: f.q,
            version: f.version,
            versionBefore: f.versionBefore,
            sort: f.sort,
            order: f.order,
            ...paging(f),
          },
        }),
    }),
  user: (id: string) =>
    queryOptions({queryKey: ['user', id], queryFn: ({signal}) => api<UserDetail>(`/admin/users/${id}`, {signal})}),
  sessions: (f: SessionFilters) =>
    queryOptions({
      queryKey: ['sessions', f],
      queryFn: ({signal}) =>
        api<Page<Session>>('/admin/sessions', {
          signal,
          query: {
            userId: f.userId,
            status: f.status,
            from: dayIso(f.from, f.tz),
            to: dayIso(f.to, f.tz, true),
            sort: f.sort,
            order: f.order,
            ...paging(f),
          },
        }),
    }),
  session: (id: string) =>
    queryOptions({
      queryKey: ['session', id],
      queryFn: ({signal}) => api<SessionDetail>(`/admin/sessions/${id}`, {signal}),
      staleTime: 60_000,
    }),
  sessionGeo: (id: string) =>
    queryOptions({
      queryKey: ['session', id, 'geojson'],
      queryFn: ({signal}) => api<FeatureCollection>(`/admin/sessions/${id}/geojson`, {signal}),
      staleTime: 60_000,
    }),
  sessionPoints: (id: string) =>
    queryOptions({
      queryKey: ['session', id, 'points'],
      queryFn: ({signal}) => api<TrackPoint[]>(`/admin/sessions/${id}/points`, {signal, query: {limit: 50_000}}),
      staleTime: 60_000,
    }),
  activity: (f: ActivityFilters) =>
    queryOptions({
      queryKey: ['activity', f],
      queryFn: ({signal}) =>
        api<Page<ActivityEvent>>('/admin/activity', {
          signal,
          query: {
            userId: f.userId,
            type: f.type,
            from: dayIso(f.from, f.tz),
            to: dayIso(f.to, f.tz, true),
            ...paging(f),
          },
        }),
    }),
  activityTypes: () =>
    queryOptions({
      queryKey: ['activity-types'],
      queryFn: () => api<ActivityType[]>('/admin/activity/types'),
      staleTime: 5 * 60_000,
    }),
  sync: (f: SyncFilters) =>
    queryOptions({
      queryKey: ['sync', f],
      queryFn: ({signal}) => api<Page<SyncBatch>>('/admin/sync-batches', {signal, query: {userId: f.userId, ...paging(f)}}),
    }),
  roadReports: (f: RoadReportFilters) =>
    queryOptions({
      queryKey: ['roadReports', f],
      queryFn: ({signal}) =>
        api<Page<RoadReport>>('/admin/road-reports', {
          signal,
          query: {
            type: f.type,
            status: f.status,
            from: dayIso(f.from, f.tz),
            to: dayIso(f.to, f.tz, true),
            ...paging(f),
          },
        }),
    }),
  roadReportAnswers: (id: string) =>
    queryOptions({
      queryKey: ['roadReports', id, 'answers'],
      queryFn: ({signal}) => api<RoadReportAnswer[]>(`/admin/road-reports/${id}/answers`, {signal}),
    }),
  roadReportStats: (days: Period) =>
    queryOptions({
      queryKey: ['roadReports', 'stats', days],
      queryFn: ({signal}) => api<RoadReportStats>('/admin/road-reports/stats', {signal, query: {days}}),
    }),
  live: (minutes: number) =>
    queryOptions({
      queryKey: ['live', minutes],
      queryFn: ({signal}) => api<LivePosition[]>('/admin/live', {signal, query: {minutes}}),
      refetchInterval: 10_000,
      refetchIntervalInBackground: false,
    }),
};

/**
 * A paginated list: keeps the previous page on screen while the next one loads (no flicker) and prefetches
 * the following page, so "next" is usually instant.
 */
export function usePagedQuery<F extends Paging, T, K extends QueryKey>(
  factory: (f: F) => UseQueryOptions<Page<T>, Error, Page<T>, K>,
  filters: F,
) {
  const client = useQueryClient();
  const result = useQuery({...factory(filters), placeholderData: keepPreviousData});
  const total = result.data?.total ?? 0;
  useEffect(() => {
    if (filters.page * filters.pageSize < total) void client.prefetchQuery(factory({...filters, page: filters.page + 1}));
    // factory is a module-level function; filters are compared by value.
  }, [client, total, JSON.stringify(filters)]); // eslint-disable-line react-hooks/exhaustive-deps
  return result;
}

/** Block / unblock or change the role, shown at once in every cached users page and rolled back on error. */
export function useUpdateUser() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({id, ...body}: {id: string; status?: UserStatus; role?: Role}) =>
      api<User>(`/admin/users/${id}`, {method: 'PATCH', body: JSON.stringify(body)}),
    onMutate: async ({id, ...patch}) => {
      await client.cancelQueries({queryKey: ['users']});
      await client.cancelQueries({queryKey: ['user', id]});
      const pages = client.getQueriesData<Page<User>>({queryKey: ['users']});
      const detail = client.getQueryData<UserDetail>(['user', id]);
      client.setQueriesData<Page<User>>({queryKey: ['users']}, old =>
        old ? {...old, items: old.items.map(u => (u.id === id ? {...u, ...patch} : u))} : old,
      );
      if (detail) client.setQueryData<UserDetail>(['user', id], {...detail, ...patch});
      return {pages, detail};
    },
    onError: (_e, {id}, ctx) => {
      ctx?.pages.forEach(([key, data]) => client.setQueryData(key, data));
      if (ctx?.detail) client.setQueryData(['user', id], ctx.detail);
    },
    onSettled: (_d, _e, {id}) => {
      void client.invalidateQueries({queryKey: ['users']});
      void client.invalidateQueries({queryKey: ['user', id]});
    },
  });
}

/** The signed-in admin's own password, checked against the current one. */
export function useChangePassword() {
  return useMutation({
    mutationFn: (body: {currentPassword: string; newPassword: string}) =>
      api<{ok: boolean}>('/admin/me/password', {method: 'PUT', body: JSON.stringify(body)}),
  });
}

/** Sets (value) or generates (no value) a user's app PIN or an admin's dashboard password. */
export function useSetUserPassword() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({id, ...body}: {id: string; value?: string; signOut?: boolean}) =>
      api<PasswordResult>(`/admin/users/${id}/password`, {method: 'POST', body: JSON.stringify(body)}),
    onSettled: (_d, _e, {id}) => {
      void client.invalidateQueries({queryKey: ['users']});
      void client.invalidateQueries({queryKey: ['user', id]});
    },
  });
}

/** Sends a notification, or a test to the admin's own devices. The same requestId twice creates it once. */
export function useSendNotification() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: NotificationBody) =>
      api<{id: string; created: boolean}>('/admin/notifications', {method: 'POST', body: JSON.stringify(body)}),
    onSettled: () => void client.invalidateQueries({queryKey: ['notifications']}),
  });
}

export function useCancelNotification() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<{cancelled: boolean}>(`/admin/notifications/${id}/cancel`, {method: 'POST'}),
    onSettled: () => void client.invalidateQueries({queryKey: ['notifications']}),
  });
}

export function useSaveFilterSet() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: {name: string; audience: NotificationAudience; rules: NotificationRules}) =>
      api<NotificationFilterSet>('/admin/notification-filters', {method: 'POST', body: JSON.stringify(body)}),
    onSettled: () => void client.invalidateQueries({queryKey: ['notificationFilters']}),
  });
}

export function useDeleteFilterSet() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/admin/notification-filters/${id}`, {method: 'DELETE'}),
    onSettled: () => void client.invalidateQueries({queryKey: ['notificationFilters']}),
  });
}

/** A reply of the team (text, voice note or photo); the same id twice is stored once. */
export function useFeedbackReply(userId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: FeedbackReply) =>
      api<FeedbackMessage>(`/admin/feedback/${userId}`, {method: 'POST', body: JSON.stringify(body)}),
    onSettled: () => void client.invalidateQueries({queryKey: ['feedback']}),
  });
}

/** The open conversation was seen up to [upTo]: two blue ticks on the phone. */
export function useFeedbackSeen() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({userId, upTo}: {userId: string; upTo: number}) =>
      api<{seen: number}>(`/admin/feedback/${userId}/seen`, {method: 'POST', body: JSON.stringify({upTo})}),
    onSuccess: res => {
      if (res.seen > 0) {
        void client.invalidateQueries({queryKey: ['feedback']});
        void client.invalidateQueries({queryKey: ['feedbackUnseen']});
      }
    },
  });
}

/** Takes an active road report off the map; it stays in the statistics. */
export function useRemoveRoadReport() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<{removed: boolean}>(`/admin/road-reports/${id}`, {method: 'DELETE'}),
    onSettled: () => void client.invalidateQueries({queryKey: ['roadReports']}),
  });
}
