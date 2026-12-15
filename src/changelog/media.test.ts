import { mediaKind, mediaProblems, readReleaseNote, releaseNoteProblems } from './media.js';

describe('release notes', () => {
	it("reads a note's headline and bullets", () => {
		expect(readReleaseNote('# Phone page\n\n- Accept requests\n- See today\n')).toStrictEqual({
			bullets: ['Accept requests', 'See today'],
			headline: 'Phone page',
		});
		expect(readReleaseNote('- Only a bullet\n')).toStrictEqual({ bullets: ['Only a bullet'], headline: null });
	});

	it('keeps notes short and plain', () => {
		expect(releaseNoteProblems('# Phone page\n- Accept requests\n')).toStrictEqual([]);
		expect(releaseNoteProblems('')).toStrictEqual(['Add a headline or at least one bullet.']);
		expect(
			releaseNoteProblems(`# ${'h'.repeat(61)}\n- a\n- b\n- c\n- ${'x'.repeat(101)}\n- [link](https://x.y)\nstray`),
		).toStrictEqual([
			'Use an optional "# Headline" first, then "- " bullets; found: stray',
			`Keep the headline to at most 60 characters: ${'h'.repeat(61)}`,
			'Keep at most 3 bullets (found 5).',
			`Keep each bullet to at most 100 characters: ${'x'.repeat(101)}`,
			'Keep it plain text (no links or HTML): - [link](https://x.y)',
		]);
	});

	it('accepts a headline and bullets exactly at their limits', () => {
		expect(releaseNoteProblems(`# ${'h'.repeat(60)}\n- ${'x'.repeat(100)}\n- b\n- c\n`)).toStrictEqual([]);
	});

	it('takes a headline alone or bullets alone, without the spaces around them', () => {
		expect(releaseNoteProblems('# Only a headline')).toStrictEqual([]);
		expect(releaseNoteProblems('- Only a bullet')).toStrictEqual([]);
		expect(readReleaseNote('  #   Spaced headline  \r\n-    spaced bullet  ')).toStrictEqual({
			bullets: ['spaced bullet'],
			headline: 'Spaced headline',
		});
	});

	it('wants the headline first and nothing but bullets after it', () => {
		expect(releaseNoteProblems('- a\n# Late headline')).toStrictEqual([
			'Use an optional "# Headline" first, then "- " bullets; found: # Late headline',
		]);
		expect(releaseNoteProblems('Hello\n- a')).toStrictEqual([
			'Use an optional "# Headline" first, then "- " bullets; found: Hello',
		]);
		expect(releaseNoteProblems('- An <img src=x> here')).toStrictEqual([
			'Keep it plain text (no links or HTML): - An <img src=x> here',
		]);
		expect(releaseNoteProblems('- Loads in under 2 < 3 seconds')).toStrictEqual([]);
	});
});

describe('media', () => {
	it('accepts a few small images and clips, and says what is wrong otherwise', () => {
		expect(mediaKind('Booking.PNG')).toBe('image');
		expect(mediaKind('flow.mp4')).toBe('clip');
		expect(mediaKind('notes.txt')).toBeNull();
		expect([mediaKind('shot.png.txt'), mediaKind('README'), mediaKind('a.mp4.png')]).toStrictEqual([
			null,
			null,
			'image',
		]);
		expect(
			mediaProblems([
				{ name: 'a.png', size: 1_000_000 },
				{ name: 'b.mov', size: 5_000_000 },
				{ name: 'c.webp', size: 0 },
			]),
		).toStrictEqual([]);
		expect(
			mediaProblems([
				{ name: 'a.png', size: 400_000 },
				{ name: 'b.mp4', size: 4_000_000 },
			]),
		).toStrictEqual([]);
		expect(
			mediaProblems([
				{ name: 'a.png', size: 2_000_000 },
				{ name: 'b.mp4', size: 6_000_000 },
				{ name: 'c.txt', size: 10 },
				{ name: 'd.gif', size: 10 },
			]),
		).toStrictEqual([
			'Keep at most 3 files (found 4).',
			'a.png is 2.0 MB; keep an image under 1.0 MB.',
			'b.mp4 is 6.0 MB; keep a clip under 5.0 MB.',
			'c.txt: use .gif, .jpeg, .jpg, .mov, .mp4, .png, .webp (Slack shows those inline).',
		]);
	});
});
