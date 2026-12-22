import { describe, it, expect } from 'vitest';
import {
  buildTopic, buildLwtTopic, buildBaseTopic, PREFIX_CMND, PREFIX_STAT, PREFIX_TELE, type TopicParts,
} from '../lib/TopicBuilder.js';

const defaultParts: TopicParts = {
  ft: '%prefix%/%topic%/',
  tp: ['cmnd', 'stat', 'tele'],
  t: 'my_light',
};

describe('buildTopic', () => {
  it('builds a cmnd topic', () => {
    expect(buildTopic(defaultParts, PREFIX_CMND, 'POWER')).toBe('cmnd/my_light/POWER');
  });

  it('builds a stat topic', () => {
    expect(buildTopic(defaultParts, PREFIX_STAT, 'RESULT')).toBe('stat/my_light/RESULT');
  });

  it('builds a tele topic', () => {
    expect(buildTopic(defaultParts, PREFIX_TELE, 'STATE')).toBe('tele/my_light/STATE');
  });

  it('replaces %hostname% placeholder', () => {
    const parts: TopicParts = {
      ft: '%prefix%/%hostname%/',
      tp: ['cmnd', 'stat', 'tele'],
      t: 'unused',
      hn: 'tasmota-ABCD',
    };
    expect(buildTopic(parts, PREFIX_CMND, 'POWER')).toBe('cmnd/tasmota-ABCD/POWER');
  });

  it('replaces %id% with the whole MAC, as NetworkUniqueId does', () => {
    const parts: TopicParts = {
      ft: '%prefix%/%id%/',
      tp: ['cmnd', 'stat', 'tele'],
      t: 'unused',
      mac: 'AABBCCDDEEFF',
    };
    expect(buildTopic(parts, PREFIX_CMND, 'POWER')).toBe('cmnd/AABBCCDDEEFF/POWER');
  });

  it('handles custom prefix names', () => {
    const parts: TopicParts = {
      ft: '%prefix%/%topic%/',
      tp: ['cmd', 'status', 'telemetry'],
      t: 'device1',
    };
    expect(buildTopic(parts, PREFIX_TELE, 'LWT')).toBe('telemetry/device1/LWT');
  });
});

describe('custom FullTopic (GetTopic_P, support_tasmota.ino)', () => {
  const parts = (ft: string): TopicParts => ({
    ft, tp: ['cmnd', 'stat', 'tele'], t: 'plug', hn: 'tasmota-plug', mac: 'DC4F22A1B2CC',
  });

  it.each([
    ['%topic%/%prefix%/', 'plug/stat/RESULT', 'plug/tele/LWT', 'plug/cmnd/POWER'],
    ['home/%prefix%/%topic%/', 'home/stat/plug/RESULT', 'home/tele/plug/LWT', 'home/cmnd/plug/POWER'],
    ['%prefix%/top_floor/bathroom/%topic%/', 'stat/top_floor/bathroom/plug/RESULT', 'tele/top_floor/bathroom/plug/LWT', 'cmnd/top_floor/bathroom/plug/POWER'],
    ['tasmota/%id%/%prefix%', 'tasmota/DC4F22A1B2CC/stat/RESULT', 'tasmota/DC4F22A1B2CC/tele/LWT', 'tasmota/DC4F22A1B2CC/cmnd/POWER'],
  ])('%s', (ft, stat, tele, cmnd) => {
    expect(buildTopic(parts(ft), PREFIX_STAT, 'RESULT')).toBe(stat);
    expect(buildTopic(parts(ft), PREFIX_TELE, 'LWT')).toBe(tele);
    expect(buildTopic(parts(ft), PREFIX_CMND, 'POWER')).toBe(cmnd);
  });

  it('adds the prefix to command topics when the FullTopic has none', () => {
    expect(buildTopic(parts('home/%topic%/'), PREFIX_CMND, 'POWER')).toBe('home/plug/cmnd/POWER');
    expect(buildTopic(parts('home/%topic%/'), PREFIX_STAT, 'RESULT')).toBe('home/plug/RESULT');
  });

  it('adds the trailing slash, drops # and collapses //', () => {
    expect(buildTopic(parts('home/%prefix%/%topic%'), PREFIX_STAT, 'RESULT')).toBe('home/stat/plug/RESULT');
    expect(buildTopic(parts('home#/%prefix%//%topic%/'), PREFIX_STAT, 'RESULT')).toBe('home/stat/plug/RESULT');
  });

  it('replaces every occurrence of a token, as Arduino String.replace does', () => {
    expect(buildTopic(parts('%topic%/%prefix%/%topic%/'), PREFIX_STAT, 'RESULT')).toBe('plug/stat/plug/RESULT');
  });

  it('buildBaseTopic is the topic without the last level', () => {
    expect(buildBaseTopic(parts('%topic%/%prefix%/'), PREFIX_TELE)).toBe('plug/tele/');
    expect(buildBaseTopic(defaultParts, PREFIX_STAT)).toBe('stat/my_light/');
  });
});

describe('values in topics (#99)', () => {
  const parts: TopicParts = {
    ft: '%prefix%/%topic%/', tp: ['home/cmnd', 'home/stat', 'home/tele'], t: 'garage/plug', hn: 'tasmota-plug', mac: 'DC4F22A1B2CD',
  };

  it('keeps / in prefixes and the Topic, as the firmware allows', () => {
    expect(buildTopic(parts, PREFIX_CMND, 'Power')).toBe('home/cmnd/garage/plug/Power');
    expect(buildTopic(parts, PREFIX_STAT, 'RESULT')).toBe('home/stat/garage/plug/RESULT');
    expect(buildBaseTopic(parts, PREFIX_TELE)).toBe('home/tele/garage/plug/');
  });

  it('collapses the // a prefix ending in / would leave', () => {
    expect(buildTopic({ ...parts, tp: ['cmnd/', 'stat/', 'tele/'], t: 'plug' }, PREFIX_STAT, 'RESULT')).toBe('stat/plug/RESULT');
  });

  it('never lets an MQTT wildcard or null byte through', () => {
    const hostile: TopicParts = {
      ft: '%prefix%/%topic%/%hostname%/', tp: ['c+', 's#', 't\0'], t: '#', hn: 'a/+', mac: 'DC4F22A1B2CD',
    };
    for (const prefix of [PREFIX_CMND, PREFIX_STAT, PREFIX_TELE]) {
      expect(buildTopic(hostile, prefix, 'X/#')).not.toMatch(/[+#\0]/);
    }
    expect(buildTopic(hostile, PREFIX_STAT, 'X/#')).toBe('s_/_/a__/X__');
  });
});

describe('buildLwtTopic', () => {
  it('builds LWT topic on tele prefix', () => {
    expect(buildLwtTopic(defaultParts)).toBe('tele/my_light/LWT');
  });
});
