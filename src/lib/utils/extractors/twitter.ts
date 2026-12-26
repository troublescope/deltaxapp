import { field, text, list, count, isRecord } from '../../core/json.js';
import type { MediaItem } from '../media.js';
import { fetch } from '../../core/http.js';

const TWITTER_BEARER =
  'Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';

function bestVideo(variants: unknown[]) {
  let best: string | undefined,
    rate = -1;
  for (const variant of variants) {
    const url = text(variant, 'url');
    const bitrate = count(variant, 'bitrate') ?? 0;
    if (url && text(variant, 'content_type') === 'video/mp4' && bitrate > rate) {
      best = url;
      rate = bitrate;
    }
  }
  return best;
}
export const TWITTER_URL_REGEX =
  /https?:\/\/(?:www\.)?(?:fx|vx|fixup)?(?:twitter|x)\.com\/(?:[^/\s]+)\/status\/(?<id>\d+)/i;

export const TCO_URL_REGEX = /https?:\/\/t\.co\/(?<id>[\w-]+)/i;

/**
 * Resolve t.co short links to canonical tweet URL
 */
export async function resolveTco(url: string) {
  try {
    const res = await fetch(url, { method: 'HEAD', redirect: 'follow' });
    return res.url || url;
  } catch {
    return url;
  }
}

/**
 * Method 1: FxTwitter API (Fastest, rich metadata, all video variants).
 * Sourced from DeltaBox/PagerApi.
 */
async function extractViaFxTwitter(tweetId: string) {
  try {
    const apiUrl = `https://api.fxtwitter.com/status/${tweetId}`;
    const res = await fetch(apiUrl, {
      headers: {
        'user-agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        accept: 'application/json',
      },
    });

    if (!res.ok) return null;
    const data = await res.json();
    const tweet = field(data, 'tweet');
    if (!tweet) return null;
    const author = {
      name: text(tweet, 'author', 'name'),
      username: text(tweet, 'author', 'screen_name'),
    };
    const caption = text(tweet, 'text') || '';
    const items: MediaItem[] = [];
    const media = field(tweet, 'media');
    const all = list(media, 'all');
    for (const m of all.length ? all : [...list(media, 'photos'), ...list(media, 'videos')]) {
      const kind = text(m, 'type') ?? (field(m, 'variants') ? 'video' : 'photo');
      const video = kind === 'video' || kind === 'gif';
      const url = (video ? bestVideo(list(m, 'variants')) : undefined) || text(m, 'url');
      if (url && (video || kind === 'photo'))
        items.push({
          type: video ? 'video' : 'photo',
          url,
          thumbnailUrl: text(m, 'thumbnail_url'),
          width: count(m, 'width'),
          height: count(m, 'height'),
        });
    }
    if (items.length > 0) {
      return {
        platform: 'twitter',
        id: tweetId,
        caption,
        author,
        stats: {
          likes:
            typeof count(tweet, 'likes') === 'number'
              ? count(tweet, 'likes')
              : count(tweet, 'favorites'),
          comments:
            typeof count(tweet, 'replies') === 'number' ? count(tweet, 'replies') : undefined,
          shares:
            typeof count(tweet, 'retweets') === 'number' ? count(tweet, 'retweets') : undefined,
          views: typeof count(tweet, 'views') === 'number' ? count(tweet, 'views') : undefined,
        },
        items,
      };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Fetch guest token from Twitter Guest API
 */
async function getGuestToken() {
  try {
    const res = await fetch('https://api.x.com/1.1/guest/activate.json', {
      method: 'POST',
      headers: {
        authorization: TWITTER_BEARER,
        'user-agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return text(data, 'guest_token') || null;
  } catch {
    return null;
  }
}

/**
 * Method 2: Extract Twitter media using Twitter GraphQL Guest Mode API
 */
async function extractViaGuestApi(tweetId: string) {
  const guestToken = await getGuestToken();
  if (!guestToken) return null;

  const variables = {
    tweetId,
    withCommunity: false,
    includePromotedContent: false,
    withVoice: false,
  };
  const features = {
    creator_subscriptions_tweet_preview_api_enabled: true,
    tweetypie_unmention_optimization_enabled: true,
    responsive_web_edit_tweet_api_enabled: true,
    graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
    view_counts_everywhere_api_enabled: true,
    longform_notetweets_consumption_enabled: true,
    responsive_web_graphql_timeline_navigation_enabled: true,
  };

  const url = `https://x.com/i/api/graphql/2ICDjqPd81tulZcYrtpTuQ/TweetResultByRestId?variables=${encodeURIComponent(
    JSON.stringify(variables),
  )}&features=${encodeURIComponent(JSON.stringify(features))}`;

  const res = await fetch(url, {
    headers: {
      authorization: TWITTER_BEARER,
      'x-guest-token': guestToken,
      'user-agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      accept: '*/*',
    },
  });

  if (!res.ok) return null;
  const data = await res.json();
  const result = field(data, 'data', 'tweetResult', 'result');
  const tweet = field(result, 'legacy') || field(result, 'tweet', 'legacy');
  const user = field(result, 'core', 'user_results', 'result', 'legacy');
  const caption = text(tweet, 'full_text') || '';
  const items: MediaItem[] = [];
  for (const entity of list(
    field(tweet, 'extended_entities', 'media') || field(tweet, 'entities', 'media'),
  )) {
    const type = text(entity, 'type');
    const photo = text(entity, 'media_url_https');
    if (type === 'video' || type === 'animated_gif') {
      const url = bestVideo(list(entity, 'video_info', 'variants'));
      if (url) items.push({ type: 'video', url, thumbnailUrl: photo });
    } else if (type === 'photo' && photo) items.push({ type: 'photo', url: photo });
  }
  if (items.length === 0) return null;

  return {
    platform: 'twitter',
    id: tweetId,
    caption,
    author: {
      name: text(user, 'name'),
      username: text(user, 'screen_name'),
    },
    items,
  };
}

/**
 * Method 3: Fallback VxTwitter API
 */
async function extractViaVxTwitter(tweetId: string) {
  try {
    const res = await fetch(`https://api.vxtwitter.com/Twitter/status/${tweetId}`, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
    });

    if (!res.ok) return null;
    const data = await res.json();
    if (!isRecord(data) || data.error) return null;

    const items: MediaItem[] = [];

    if (data.mediaURLs && Array.isArray(data.mediaURLs)) {
      for (const mUrl of data.mediaURLs) {
        if (typeof mUrl !== 'string') continue;
        const isVideo =
          mUrl.includes('.mp4') || mUrl.includes('/video/') || data.hasMedia === 'video';

        items.push({
          type: isVideo ? 'video' : 'photo',
          url: mUrl,
        });
      }
    }

    if (items.length === 0) return null;

    return {
      platform: 'twitter',
      id: tweetId,
      caption: text(data, 'text') || '',
      author: {
        name: text(data, 'user_name'),
        username: text(data, 'user_screen_name'),
      },
      items,
    };
  } catch {
    return null;
  }
}

/**
 * Extract Twitter media chaining:
 * FxTwitter API -> Twitter GraphQL Guest API -> VxTwitter
 */
export async function extractTwitter(inputUrl: string) {
  let url = inputUrl;
  if (TCO_URL_REGEX.test(url)) {
    url = await resolveTco(url);
  }

  const match = url.match(TWITTER_URL_REGEX);
  if (!match?.groups?.id) return null;
  const tweetId = match.groups.id;

  const fxResult = await extractViaFxTwitter(tweetId);
  if (fxResult && fxResult.items.length > 0) {
    return fxResult;
  }

  const guestResult = await extractViaGuestApi(tweetId).catch(() => null);
  if (guestResult && guestResult.items.length > 0) {
    return guestResult;
  }

  const vxResult = await extractViaVxTwitter(tweetId);
  if (vxResult && vxResult.items.length > 0) {
    return vxResult;
  }

  return null;
}
