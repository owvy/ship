import { isViewportName, screenshotFileName, screenshotUrl } from './screenshot.js';

describe('screenshots', () => {
	it('names a shot after its page and size', () => {
		expect(screenshotFileName('/dashboard/calendar', 'tablet')).toBe('dashboard-calendar-tablet.png');
		expect(screenshotFileName('/', 'phone')).toBe('home-phone.png');
		expect(screenshotFileName('/Book/DogCity?step=2', 'desktop')).toBe('book-dogcity-desktop.png');
		expect(screenshotFileName('http://app.localhost:3000/settings?x=1', 'tablet')).toBe('settings-tablet.png');
	});

	it('joins the page to a base URL that may have a path', () => {
		expect(screenshotUrl('http://localhost:3000', '/a/b?c=1')).toBe('http://localhost:3000/a/b?c=1');
		expect(screenshotUrl('http://localhost:3000/en/', 'about')).toBe('http://localhost:3000/en/about');
		expect(screenshotUrl('http://localhost:3000', 'http://app.localhost:3000/x')).toBe('http://app.localhost:3000/x');
	});

	it('knows its sizes', () => {
		expect(isViewportName('phone')).toBe(true);
		expect(isViewportName('watch')).toBe(false);
	});
});
