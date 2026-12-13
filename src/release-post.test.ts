import { parseConfig } from './config.js';
import { mediaKind, mediaProblems, readReleaseNote, releaseNoteProblems } from './media.js';
import {
	failureMessage,
	formatReleasePreview,
	releasePost,
	type ShippedPullRequest,
	slackText,
} from './release-post.js';

const repositoryUrl = 'https://github.com/acme/app';
const file = (name: string) => ({ bytes: new TextEncoder().encode(name), name });
const base = { commit: 'abc1234', deployed: '0000aaa', otherCommits: 0, repositoryUrl, siteName: 'acme.app' };
const { media, releaseNote } = parseConfig({}, 'acme/app');

const shipped: ShippedPullRequest[] = [
	// Newest first, as git lists them.
	{ files: [], note: null, number: 763, title: 'Bump npm packages' },
	{
		files: [file('phone.webp'), file('accept.mp4')],
		note: { bullets: ['Accept or decline requests', "See today's appointments"], headline: 'Requests on your phone' },
		number: 756,
		title: 'Answer booking requests on a phone',
	},
	{ files: [], note: null, number: 758, title: 'Fix a colour test' },
	{ files: [file('portraits.webp')], note: null, number: 765, title: 'Pets <other> & co' },
];

describe('releasePost', () => {
	it("lists each feature's headline in the header, then one reply per feature, oldest first", () => {
		const post = releasePost({ ...base, pullRequests: shipped });
		expect(post.header.text).toBe(
			[
				':rocket: *acme.app is updated* · 2 new things · also 2 smaller fixes and updates (<https://github.com/acme/app/compare/0000aaa...abc1234|see all on GitHub>)',
				'• Pets &lt;other&gt; &amp; co',
				'• Requests on your phone',
				'_Pictures and details in the thread_ :point_down:',
			].join('\n'),
		);
		expect(
			post.features.map(({ files, number, text }) => ({ names: files.map(({ name }) => name), number, text })),
		).toStrictEqual([
			{
				names: ['portraits.webp'],
				number: 765,
				text: '*Pets &lt;other&gt; &amp; co* <https://github.com/acme/app/pull/765|#765>',
			},
			{
				names: ['phone.webp', 'accept.mp4'],
				number: 756,
				text: "*Requests on your phone* <https://github.com/acme/app/pull/756|#756>\n• Accept or decline requests\n• See today's appointments",
			},
		]);
	});

	it('counts a release note without pictures as a feature', () => {
		const post = releasePost({
			...base,
			pullRequests: [{ files: [], note: { bullets: [], headline: 'Faster' }, number: 1, title: 'Speed' }],
		});
		expect(post.header.text).toBe(
			':rocket: *acme.app is updated* · 1 new thing\n• Faster\n_Pictures and details in the thread_ :point_down:',
		);
		expect(post.features).toHaveLength(1);
	});

	it('says when there are only smaller changes, nothing, or no earlier deploy', () => {
		expect(releasePost({ ...base, pullRequests: shipped.slice(0, 1) }).header.text).toBe(
			':rocket: *acme.app is updated* · 1 smaller fix or update (<https://github.com/acme/app/compare/0000aaa...abc1234|see all on GitHub>)',
		);
		expect(releasePost({ ...base, pullRequests: [] }).header.text).toBe(
			':rocket: *acme.app is updated* · nothing new merged since the last deploy',
		);
		expect(releasePost({ ...base, pullRequests: [], siteUrl: 'https://acme.app' }).header.text).toBe(
			':rocket: *<https://acme.app|acme.app> is updated* · nothing new merged since the last deploy',
		);
		expect(releasePost({ ...base, deployed: null, pullRequests: [] }).header.text).toBe(
			':rocket: *acme.app is updated* · to <https://github.com/acme/app/commit/abc1234|abc1234>, the first recorded deploy',
		);
	});

	it('counts commits pushed without a pull request as smaller changes', () => {
		expect(releasePost({ ...base, otherCommits: 1, pullRequests: [] }).header.text).toMatch(/1 smaller fix or update/);
	});

	it("keeps a title's own **bold** from nesting in the bold headline", () => {
		const [feature] = releasePost({
			...base,
			pullRequests: [{ files: [file('a.png')], note: null, number: 9, title: 'Add **phone** page' }],
		}).features;
		expect(feature?.text).toBe('*Add phone page* <https://github.com/acme/app/pull/9|#9>');
	});

	it('previews the post as plain text', () => {
		expect(formatReleasePreview(releasePost({ ...base, pullRequests: shipped.slice(0, 2) }))).toBe(
			[
				':rocket: *acme.app is updated* · 1 new thing · also 1 smaller fix or update (see all on GitHub)',
				'• Requests on your phone',
				'_Pictures and details in the thread_ :point_down:',
				'',
				'*Requests on your phone* #756',
				'• Accept or decline requests',
				"• See today's appointments",
				'  [phone.webp]',
				'  [accept.mp4]',
			].join('\n'),
		);
	});
});

describe('failureMessage', () => {
	it('keeps a failure to its first line, escaped', () => {
		expect(
			failureMessage({
				commit: 'abc1234',
				reason: '\n!! acme.app IS LIVE <but> its smoke check failed.\nmore',
				repositoryUrl,
				siteName: 'acme.app',
			}),
		).toBe(
			':warning: Deploying <https://github.com/acme/app/commit/abc1234|abc1234> to acme.app failed: !! acme.app IS LIVE &lt;but&gt; its smoke check failed.',
		);
	});

	it("says the site wasn't changed when an earlier site failed first", () => {
		expect(
			failureMessage({
				commit: 'abc1234',
				failedAt: 'acme.dev',
				reason: 'Migrations failed.',
				repositoryUrl,
				siteName: 'acme.app',
			}),
		).toBe(
			":warning: Deploying <https://github.com/acme/app/commit/abc1234|abc1234> to acme.app failed on acme.dev, first, so acme.app wasn't changed: Migrations failed.",
		);
	});
});

describe('slackText', () => {
	it("escapes Slack's control characters and turns **bold** into *bold*", () => {
		expect(slackText('**Save** <b> & <@U123>')).toBe('*Save* &lt;b&gt; &amp; &lt;@U123&gt;');
	});
});

describe('release notes', () => {
	it("reads a note's headline and bullets", () => {
		expect(readReleaseNote('# Phone page\n\n- Accept requests\n- See today\n')).toStrictEqual({
			bullets: ['Accept requests', 'See today'],
			headline: 'Phone page',
		});
		expect(readReleaseNote('- Only a bullet\n')).toStrictEqual({ bullets: ['Only a bullet'], headline: null });
	});

	it('keeps notes short and plain', () => {
		expect(releaseNoteProblems('# Phone page\n- Accept requests\n', releaseNote)).toStrictEqual([]);
		expect(releaseNoteProblems('', releaseNote)).toStrictEqual(['Add a headline or at least one bullet.']);
		expect(
			releaseNoteProblems(
				`# ${'h'.repeat(61)}\n- a\n- b\n- c\n- ${'x'.repeat(101)}\n- [link](https://x.y)\nstray`,
				releaseNote,
			),
		).toStrictEqual([
			'Use an optional "# Headline" first, then "- " bullets; found: stray',
			`Keep the headline to at most 60 characters: ${'h'.repeat(61)}`,
			'Keep at most 3 bullets (found 5).',
			`Keep each bullet to at most 100 characters: ${'x'.repeat(101)}`,
			'Keep it plain text (no links or HTML): - [link](https://x.y)',
		]);
	});

	it('accepts a headline and bullets exactly at their limits', () => {
		expect(releaseNoteProblems(`# ${'h'.repeat(60)}\n- ${'x'.repeat(100)}\n`, releaseNote)).toStrictEqual([]);
	});
});

describe('media', () => {
	it('accepts a few small images and clips, and says what is wrong otherwise', () => {
		expect(mediaKind('Booking.PNG')).toBe('image');
		expect(mediaKind('flow.mp4')).toBe('clip');
		expect(mediaKind('notes.txt')).toBeNull();
		expect(
			mediaProblems(
				[
					{ name: 'a.png', size: 400_000 },
					{ name: 'b.mp4', size: 4_000_000 },
				],
				media,
			),
		).toStrictEqual([]);
		expect(
			mediaProblems(
				[
					{ name: 'a.png', size: 2_000_000 },
					{ name: 'b.mp4', size: 6_000_000 },
					{ name: 'c.txt', size: 10 },
					{ name: 'd.gif', size: 10 },
				],
				media,
			),
		).toStrictEqual([
			'Keep at most 3 files (found 4).',
			'a.png is 2.0 MB; keep an image under 1.0 MB.',
			'b.mp4 is 6.0 MB; keep a clip under 5.0 MB.',
			'c.txt: use .gif, .jpeg, .jpg, .mov, .mp4, .png, .webp (Slack shows those inline).',
		]);
	});
});
