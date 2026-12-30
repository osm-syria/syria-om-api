import {expect} from '@loopback/testlab';
import {alertText, mapUpdateState, MapUpdateRun, versionDate} from '../src/services/map-update.service';

describe('Map update state', () => {
  const now = Date.parse('2026-12-30T08:00:00Z');
  const run = (result: MapUpdateRun['result'], ranAt = '2026-12-25T00:10:00Z'): MapUpdateRun => ({
    ranAt,
    result,
    publishedVersion: 261110,
    upstreamVersion: 261222,
    message: 'line 3: highway|primary is now highway|secondary',
  });

  it('reads the date in a data version', () => {
    expect(versionDate(261222)).to.equal('2026-12-22');
    expect(versionDate(null)).to.be.null();
    expect(versionDate(1234)).to.be.null();
  });

  it('has no problem after a recent run that published or was up to date', () => {
    expect(mapUpdateState(run('published'), 261222, now).problem).to.be.null();
    expect(mapUpdateState(run('up_to_date'), 261110, now).problem).to.be.null();
    expect(mapUpdateState(null, 261110, now)).to.deepEqual({
      publishedVersion: 261110,
      publishedDate: '2026-11-10',
      lastRun: null,
      problem: null,
    });
  });

  it('reports a failed or unpublished run', () => {
    expect(mapUpdateState(run('error'), 261110, now).problem).to.equal('failed');
    expect(mapUpdateState(run('not_published'), 261110, now).problem).to.equal('not_published');
  });

  it('reports when the weekly run stopped', () => {
    expect(mapUpdateState(run('up_to_date', '2026-12-23T00:10:00Z'), 261110, now).problem).to.be.null();
    expect(mapUpdateState(run('up_to_date', '2026-12-21T00:10:00Z'), 261110, now).problem).to.equal('no_recent_run');
  });

  it('writes an alert in Arabic and English with the versions and the reason', () => {
    const text = alertText(mapUpdateState(run('not_published'), 261110, now));
    expect(text).to.match(/لم يُنشر تحديث الخريطة/);
    expect(text).to.match(/the map update was not published/);
    expect(text).to.match(/highway\|primary is now highway\|secondary/);
    expect(text).to.match(/Published map: 261110 \(2026-11-10\)\. Organic Maps: 261222\. Run: 2026-12-25 00:10:00 UTC/);
  });
});
