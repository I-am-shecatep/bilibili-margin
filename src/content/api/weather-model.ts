/** 天气数据模型（纯类型）：api/weather.ts、api/weather-cn.ts 和界面层共用，单独放这里避免两个数据源模块互相引用 */
import type { Loc } from '../../shared/weather-location';

export type WeatherKind = 'clear' | 'partly' | 'cloud' | 'rain' | 'drizzle' | 'storm' | 'snow' | 'sleet' | 'mist' | 'windy' | 'heat';
export interface WxHour { label: string; hour: number; kind: WeatherKind; temp: number }
export interface WxDay { name: string; kind: WeatherKind; low: number; high: number; date?: string }
export interface Wx {
  loc: Loc; temp: number; feels: number | null; wind: number | null; rainPct: number | null; kind: WeatherKind; condition: string;
  offset: number; hours: WxHour[]; days: WxDay[]; at: number;
  cached?: boolean;
  stale?: boolean;
  source?: 'nmc';
  sourceAt?: number;
}
