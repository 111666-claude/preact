import {
	Component,
	Suspense,
	createElement,
	hydrate,
	render
} from 'preact/compat';
import { setupRerender } from 'preact/test-utils';
import { setupScratch, teardown } from '../../../test/_util/helpers';
import { createLazy } from './suspense-utils';
import { vi } from 'vitest';

const h = createElement;

/** A promise thrown by a component, controlled by the test. */
function createThrownPromise() {
	/** @type {(v?: any) => void} */
	let resolve;
	/** @type {(e: any) => void} */
	let reject;
	const promise = new Promise((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

/**
 * A suspending resource with its own settlement cache, like `use(promise)`:
 * while pending it throws the promise; after settlement it renders the value
 * or re-throws the rejection reason.
 */
function createResource() {
	const ctrl = createThrownPromise();
	/** @type {'pending' | 'fulfilled' | 'rejected'} */
	let status = 'pending';
	let value;
	let reason;
	ctrl.promise.then(
		v => {
			status = 'fulfilled';
			value = v;
		},
		e => {
			status = 'rejected';
			reason = e;
		}
	);

	function Resource() {
		if (status === 'rejected') throw reason;
		if (status === 'fulfilled') return h('div', { className: 'ok' }, value);
		throw ctrl.promise;
	}

	return {
		Resource,
		/** @param {any} v */
		succeed: v => ctrl.resolve(v),
		/** @param {any} e */
		fail: e => ctrl.reject(e)
	};
}

class Catcher extends Component {
	constructor(props) {
		super(props);
		this.state = { error: null };
	}
	static getDerivedStateFromError(error) {
		return { error };
	}
	componentDidCatch(error) {
		this.props.onCatch?.(error);
	}
	handleRetry = () => {
		if (this.props.onRetry) this.props.onRetry();
		else this.setState({ error: null });
	};
	render() {
		const { error } = this.state;
		return error
			? h(
					'div',
					{ className: 'catcher' },
					h('span', { className: 'catcher-msg' }, `caught: ${error.message}`),
					this.props.retryable &&
						h('button', { className: 'retry', onClick: this.handleRetry }, 'retry')
				)
			: this.props.children;
	}
}

describe('Suspense boundary terminal states', () => {
	/** @type {HTMLDivElement} */
	let scratch, rerender, unhandledEvents;

	function onUnhandledRejection(event) {
		unhandledEvents.push(event.reason);
	}

	beforeEach(() => {
		scratch = setupScratch();
		rerender = setupRerender();
		unhandledEvents = [];
		window.addEventListener('unhandledrejection', onUnhandledRejection);
	});

	afterEach(() => {
		window.removeEventListener('unhandledrejection', onUnhandledRejection);
		teardown(scratch);
		if (unhandledEvents.length) throw unhandledEvents[0];
	});

	it('ignores a promise that resolves after the root tree unmounts', async () => {
		const { promise, resolve } = createThrownPromise();
		const contentMount = vi.fn();
		const contentUnmount = vi.fn();

		class Content extends Component {
			componentDidMount() {
				contentMount();
			}
			componentWillUnmount() {
				contentUnmount();
			}
			render() {
				return h('div', { className: 'content' }, 'real content');
			}
		}

		function Suspender() {
			throw promise;
		}

		render(
			h(
				Suspense,
				{ fallback: h('div', { className: 'fallback' }, 'fallback') },
				h(Suspender, null, h(Content))
			),
			scratch
		);
		rerender();
		expect(scratch.querySelector('.fallback')).not.to.equal(null);

		render(null, scratch);
		expect(scratch.innerHTML).to.equal('');

		resolve();
		await promise;
		await Promise.resolve();
		rerender();

		expect(scratch.innerHTML).to.equal('');
		expect(scratch.querySelectorAll('.content')).to.have.length(0);
		expect(scratch.querySelectorAll('.fallback')).to.have.length(0);
		expect(contentMount).toHaveBeenCalledTimes(0);
		expect(contentUnmount).toHaveBeenCalledTimes(0);
	});

	it('ignores a late settlement after the boundary unmounts via a parent update', async () => {
		const [Lazy, resolve] = createLazy();
		const contentMount = vi.fn();

		class LazyComp extends Component {
			componentDidMount() {
				contentMount();
			}
			render() {
				return h('div', { className: 'content' }, 'done');
			}
		}

		/** @type {() => void} */
		let hide;
		class Conditional extends Component {
			constructor(props) {
				super(props);
				this.state = { show: true };
				hide = () => this.setState({ show: false });
			}
			render() {
				return h(
					'div',
					null,
					'outer ',
					this.state.show &&
						h(
							Suspense,
							{ fallback: h('div', { className: 'fallback' }, 'loading') },
							h(Lazy)
						)
				);
			}
		}

		render(h(Conditional), scratch);
		rerender();
		expect(scratch.querySelector('.fallback')).not.to.equal(null);

		hide();
		rerender();
		expect(scratch.innerHTML).to.equal('<div>outer </div>');

		await resolve(LazyComp);
		await Promise.resolve();
		rerender();

		expect(scratch.innerHTML).to.equal('<div>outer </div>');
		expect(scratch.querySelectorAll('.content')).to.have.length(0);
		expect(contentMount).toHaveBeenCalledTimes(0);
	});

	it('ignores a late rejection after the boundary unmounts', async () => {
		const { promise, reject } = createThrownPromise();
		const onCatch = vi.fn();

		function Loader() {
			throw promise;
		}

		/** @type {() => void} */
		let hide;
		class App extends Component {
			constructor(props) {
				super(props);
				this.state = { show: true };
				hide = () => this.setState({ show: false });
			}
			render() {
				return h(
					Catcher,
					{ onCatch },
					this.state.show &&
						h(Suspense, { fallback: h('div', { className: 'fallback' }, 'fb') }, h(Loader))
				);
			}
		}

		render(h(App), scratch);
		rerender();
		hide();
		rerender();
		expect(scratch.innerHTML).to.equal('');

		reject(new Error('late-reject'));
		await promise.catch(() => {});
		for (let i = 0; i < 3; i++) {
			await Promise.resolve();
			rerender();
		}

		expect(onCatch).toHaveBeenCalledTimes(0);
		expect(scratch.innerHTML).to.equal('');
	});

	it('records a failed episode and delivers the rejection reason once to the error boundary', async () => {
		const { promise, reject } = createThrownPromise();
		const onCatch = vi.fn();

		function RawSuspender() {
			throw promise;
		}

		render(
			h(
				Catcher,
				{ onCatch },
				h(
					Suspense,
					{ fallback: h('div', { className: 'fallback' }, 'fallback') },
					h(RawSuspender)
				)
			),
			scratch
		);
		rerender();
		expect(scratch.querySelector('.fallback')).not.to.equal(null);

		reject(new Error('request-failed'));
		await promise.catch(() => {});
		rerender();
		await Promise.resolve();
		rerender();

		expect(onCatch).toHaveBeenCalledTimes(1);
		expect(onCatch.mock.calls[0][0].message).to.equal('request-failed');
		expect(scratch.querySelectorAll('.catcher')).to.have.length(1);
		expect(scratch.querySelector('.catcher-msg').textContent).to.equal(
			'caught: request-failed'
		);
		expect(scratch.querySelectorAll('.fallback')).to.have.length(0);
	});

	it('routes a rejection only to the nearest still-mounted error boundary', async () => {
		const { promise, reject } = createThrownPromise();
		const innerCatch = vi.fn();
		const outerCatch = vi.fn();

		function RawSuspender() {
			throw promise;
		}

		render(
			h(
				Catcher,
				{ onCatch: outerCatch },
				h(
					Suspense,
					{ fallback: h('div', { className: 'outer-fallback' }, 'outer-fb') },
					h(
						Catcher,
						{ onCatch: innerCatch },
						h(
							Suspense,
							{ fallback: h('div', { className: 'inner-fallback' }, 'inner-fb') },
							h(RawSuspender)
						)
					)
				)
			),
			scratch
		);
		rerender();
		expect(scratch.querySelector('.inner-fallback')).not.to.equal(null);

		reject(new Error('deep-failure'));
		await promise.catch(() => {});
		rerender();
		await Promise.resolve();
		rerender();

		expect(innerCatch).toHaveBeenCalledTimes(1);
		expect(innerCatch.mock.calls[0][0].message).to.equal('deep-failure');
		expect(outerCatch).toHaveBeenCalledTimes(0);
		expect(scratch.querySelectorAll('.catcher')).to.have.length(1);
		expect(scratch.querySelector('.catcher-msg').textContent).to.equal(
			'caught: deep-failure'
		);
		expect(scratch.querySelectorAll('.inner-fallback')).to.have.length(0);
		expect(scratch.querySelectorAll('.outer-fallback')).to.have.length(0);
	});

	it('keeps a single mounted tree through repeated cancel/remount cycles on one pending promise', async () => {
		const { promise, resolve } = createThrownPromise();
		let resolved = false;
		const contentMount = vi.fn();

		class Content extends Component {
			componentDidMount() {
				contentMount();
			}
			render() {
				return h('div', { className: 'content' }, 'content');
			}
		}

		function Loader() {
			if (!resolved) throw promise;
			return h(Content);
		}

		/** @type {() => void} */
		let toggle;
		class App extends Component {
			constructor(props) {
				super(props);
				this.state = { show: true };
				toggle = () => this.setState(s => ({ show: !s.show }));
			}
			render() {
				return h(
					'div',
					null,
					this.state.show &&
						h(
							Suspense,
							{ fallback: h('div', { className: 'fallback' }, 'fb') },
							h(Loader)
						)
				);
			}
		}

		render(h(App), scratch);
		rerender();
		for (let i = 0; i < 4; i++) {
			toggle();
			rerender();
			toggle();
			rerender();
			expect(scratch.querySelector('.fallback')).not.to.equal(null);
		}

		resolved = true;
		resolve();
		await promise;
		rerender();
		rerender();

		expect(scratch.querySelectorAll('.content')).to.have.length(1);
		expect(scratch.querySelectorAll('.fallback')).to.have.length(0);
		expect(contentMount).toHaveBeenCalledTimes(1);
	});

	it('does not duplicate content when settlement is drained repeatedly', async () => {
		const [Lazy, resolve] = createLazy();

		render(
			h(
				Suspense,
				{ fallback: h('div', { className: 'fallback' }, 'loading') },
				h(Lazy)
			),
			scratch
		);
		rerender();
		expect(scratch.querySelector('.fallback')).not.to.equal(null);

		await resolve(() => h('div', { className: 'content' }, 'one'));
		rerender();
		rerender();
		await Promise.resolve();
		rerender();

		expect(scratch.querySelectorAll('.content')).to.have.length(1);
		expect(scratch.querySelectorAll('.fallback')).to.have.length(0);
		expect(scratch.textContent).to.equal('one');
	});

	it('continues with a later successful request after a failed one is retried', async () => {
		const first = createResource();
		const second = createResource();
		const onCatch = vi.fn();
		/** @type {any} */
		let root;

		class Root extends Component {
			constructor(props) {
				super(props);
				this.state = { attempt: 0, resource: first };
				root = this;
			}
			nextRequest = () =>
				this.setState(s => ({ attempt: s.attempt + 1, resource: second }));
			render() {
				const { attempt, resource } = this.state;
				return h(
					Catcher,
					{ key: attempt, onCatch, retryable: true, onRetry: this.nextRequest },
					h(
						Suspense,
						{
							key: attempt,
							fallback: h('div', { className: 'fallback' }, 'loading')
						},
						h(resource.Resource, { key: attempt })
					)
				);
			}
		}

		render(h(Root), scratch);
		rerender();
		expect(scratch.querySelector('.fallback')).not.to.equal(null);

		first.fail(new Error('first-request-boom'));
		await new Promise(r => setTimeout(r, 0));
		rerender();
		await Promise.resolve();
		rerender();

		expect(onCatch).toHaveBeenCalledTimes(1);
		expect(scratch.querySelector('.catcher-msg').textContent).to.equal(
			'caught: first-request-boom'
		);

		// The error-boundary retry swaps in a fresh request and remounts the
		// boundary subtree (the Catcher key change resets its error state).
		root.nextRequest();
		rerender();
		expect(scratch.querySelector('.fallback')).not.to.equal(null);
		expect(onCatch).toHaveBeenCalledTimes(1);

		second.succeed('second-request-ok');
		await new Promise(r => setTimeout(r, 0));
		rerender();
		rerender();

		expect(onCatch).toHaveBeenCalledTimes(1);
		expect(scratch.querySelector('.catcher')).to.equal(null);
		expect(scratch.querySelectorAll('.fallback')).to.have.length(0);
		expect(scratch.querySelector('.ok').textContent).to.equal('second-request-ok');
	});

	it('reuses the hydrated server node when a lazy boundary resolves', async () => {
		scratch.innerHTML = '<div>Hello</div>';
		const [Lazy, resolve] = createLazy();

		hydrate(h(Suspense, null, h(Lazy)), scratch);
		rerender();
		expect(scratch.innerHTML).to.equal('<div>Hello</div>');
		const serverNode = scratch.firstChild;

		await resolve(() => h('div', null, 'Hello'));
		rerender();

		expect(scratch.innerHTML).to.equal('<div>Hello</div>');
		// Stable anchor: the server-rendered node is adopted, not replaced.
		expect(scratch.firstChild).to.equal(serverNode);
	});
});
