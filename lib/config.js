'use strict';
const path = require('path');
const env = process.env;
module.exports = {
  port: Number(env.PORT || 8080),
  dataDir: path.resolve(env.DATA_DIR || path.join(__dirname, '..', 'data')),
  podcastDir: env.PODCAST_DIR ? path.resolve(env.PODCAST_DIR) : null, // 預設 DATA_DIR/podcasts
  adminToken: env.ADMIN_TOKEN || '',
  googleTranslateKey: env.GOOGLE_TRANSLATE_KEY || '',
  enableScheduler: env.ENABLE_SCHEDULER !== '0',
  // 金十：使用者已指定 jin10.com，但官方未提供公開 API。預設關閉，取得授權或官方發布管道後設 JIN10_FEED_URL。
  jin10FeedUrl: env.JIN10_FEED_URL || '',
  userAgent: env.USER_AGENT || 'Mozilla/5.0 (compatible; SectorRadarTW/1.0)',
  // 候選與啟動門檻（沿用參考站）
  candidate: { minChange: 3, minVolumeRatio: 1.5, minCount: 5 },
  marginMinLots: 1000,
};
