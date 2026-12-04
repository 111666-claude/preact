import { act } from 'preact/test-utils';
import { createElement, render, Fragment, Component } from 'preact';
import {
	setupScratch,
	teardown,
	serializeHtml
} from '../../../test/_util/helpers';
import { useEffectAssertions } from './useEffectAssertions';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { vi } from 'vitest';

describe('useLayoutEffect', () => {
	/** @type {HTMLDivElement} */
	let scratch;

	beforeEach(() => {
		scratch = setupScratch();
	});

	afterEach(() => {
		teardown(scratch);
	});

	// Layout effects fire synchronously
	const scheduleEffectAssert = assertFn =>
		new Promise(resolve => {
			assertFn();
			resolve();
		});

	useEffectAssertions(useLayoutEffect, scheduleEffectAssert);

	it('calls the effect immediately after render', () => {
		const cleanupFunction = vi.fn();
		const callback = vi.fn(() => cleanupFunction);

		function Comp() {
			useLayoutEffect(callback);
			return null;
		}

		render(<Comp />, scratch);
		render(<Comp />, scratch);

		expect(cleanupFunction).toHaveBeenCalledOnce();
		expect(callback).toHaveBeenCalledTimes(2);

		render(<Comp />, scratch);

		expect(cleanupFunction).toHaveBeenCalledTimes(2);
		expect(callback).toHaveBeenCalledTimes(3);
	});

	it('works on a nested component', () => {
		const callback = vi.fn();

		function Parent() {
			return (
				<div>
					<Child />
				</div>
			);
		}

		function Child() {
			useLayoutEffect(callback);
			return null;
		}

		render(<Parent />, scratch);

		expect(callback).toHaveBeenCalledOnce();
	});

	it('should execute multiple layout effects in same component in the right order', () => {
		let executionOrder = [];
		const App = ({ i }) => {
			executionOrder = [];
			useLayoutEffect(() => {
				executionOrder.push('action1');
				return () => executionOrder.push('cleanup1');
			}, [i]);
			useLayoutEffect(() => {
				executionOrder.push('action2');
				return () => executionOrder.push('cleanup2');
			}, [i]);
			return <p>Test</p>;
		};
		render(<App i={0} />, scratch);
		render(<App i={2} />, scratch);
		expect(executionOrder).to.deep.equal([
			'cleanup1',
			'cleanup2',
			'action1',
			'action2'
		]);
	});

	it('should correctly display DOM', () => {
		function AutoResizeTextareaLayoutEffect(props) {
			const ref = useRef(null);
			useLayoutEffect(() => {
				// IE & Edge put textarea's value as child of textarea when reading innerHTML so use
				// cross browser serialize helper
				const actualHtml = serializeHtml(scratch);
				const expectedHTML = `<div class="${props.value}"><p>${props.value}</p><textarea></textarea></div>`;
				expect(actualHtml).to.equal(expectedHTML);
				expect(document.body.contains(ref.current)).to.equal(true);
			});
			return (
				<Fragment>
					<p>{props.value}</p>
					<textarea ref={ref} value={props.value} onChange={props.onChange} />
				</Fragment>
			);
		}

		function App(props) {
			return (
				<div class={props.value}>
					<AutoResizeTextareaLayoutEffect {...props} />
				</div>
			);
		}

		render(<App value="hi" />, scratch);
		render(<App value="hii" />, scratch);
	});

	it('should invoke layout effects after subtree is fully connected', () => {
		let ref;
		let layoutEffect = vi.fn(() => {
			const isConnected = document.body.contains(ref.current);
			expect(isConnected).to.equal(true, 'isConnected');
		});

		function Inner() {
			ref = useRef(null);
			useLayoutEffect(layoutEffect);
			return (
				<Fragment>
					<textarea ref={ref} />
					<span>hello</span>;
				</Fragment>
			);
		}

		function Outer() {
			return (
				<div>
					<Inner />
				</div>
			);
		}

		render(<Outer />, scratch);
		expect(layoutEffect).toHaveBeenCalledOnce();
	});

	// Removed children are unmounted before the new children are inserted, so a
	// cleanup only ever observes the tree it was rendered into (#1886). These
	// expectations match React 19.
	it('should call effects correctly when unmounting', () => {
		let onClick, calledFoo, calledBar, calledFooCleanup, calledBarCleanup;

		const Foo = () => {
			useLayoutEffect(() => {
				if (!calledFoo) calledFoo = scratch.innerHTML;
				return () => {
					if (!calledFooCleanup) calledFooCleanup = scratch.innerHTML;
				};
			}, []);

			return (
				<div>
					<p>Foo</p>
				</div>
			);
		};

		const Bar = () => {
			useLayoutEffect(() => {
				if (!calledBar) calledBar = scratch.innerHTML;
				return () => {
					if (!calledBarCleanup) calledBarCleanup = scratch.innerHTML;
				};
			}, []);

			return (
				<div>
					<p>Bar</p>
				</div>
			);
		};

		function App() {
			const [current, setCurrent] = useState('/foo');

			onClick = () => setCurrent(current === '/foo' ? '/bar' : '/foo');

			return (
				<Fragment>
					<button onClick={onClick}>next</button>

					{current === '/foo' && <Foo />}
					{current === '/bar' && <Bar />}
				</Fragment>
			);
		}

		render(<App />, scratch);
		expect(calledFoo).to.equal(
			'<button>next</button><div><p>Foo</p></div>',
			'calledFoo'
		);

		act(() => onClick());
		expect(calledFooCleanup).to.equal(
			'<button>next</button><div><p>Foo</p></div>',
			'calledFooCleanup'
		);
		expect(calledBar).to.equal(
			'<button>next</button><div><p>Bar</p></div>',
			'calledBar'
		);

		act(() => onClick());
		expect(calledBarCleanup).to.equal(
			'<button>next</button><div><p>Bar</p></div>',
			'calledBarCleanup'
		);
	});

	it('should throw an error upwards', () => {
		const spy = vi.fn();
		let errored = false;

		const Page1 = () => {
			const [state, setState] = useState('loading');
			useLayoutEffect(() => {
				setState('loaded');
			}, []);
			return <p>{state}</p>;
		};

		const Page2 = () => {
			useLayoutEffect(() => {
				throw new Error('err');
			}, []);
			return <p>invisible</p>;
		};

		class App extends Component {
			componentDidCatch(err) {
				spy();
				errored = err;
				this.forceUpdate();
			}

			render(props, state) {
				if (errored) {
					return <p>Error</p>;
				}

				return <Fragment>{props.page === 1 ? <Page1 /> : <Page2 />}</Fragment>;
			}
		}

		act(() => render(<App page={1} />, scratch));
		expect(spy).not.toHaveBeenCalled();
		expect(scratch.innerHTML).to.equal('<p>loaded</p>');

		act(() => render(<App page={2} />, scratch));
		expect(spy).toHaveBeenCalledOnce();
		expect(scratch.innerHTML).to.equal('<p>Error</p>');
		errored = false;

		act(() => render(<App page={1} />, scratch));
		expect(spy).toHaveBeenCalledOnce();
		expect(scratch.innerHTML).to.equal('<p>loaded</p>');
	});

	it('should throw an error upwards from return', () => {
		const spy = vi.fn();
		let errored = false;

		const Page1 = () => {
			const [state, setState] = useState('loading');
			useLayoutEffect(() => {
				setState('loaded');
			}, []);
			return <p>{state}</p>;
		};

		const Page2 = () => {
			useLayoutEffect(() => {
				return () => {
					throw new Error('err');
				};
			}, []);
			return <p>Load</p>;
		};

		class App extends Component {
			componentDidCatch(err) {
				spy();
				errored = err;
				this.forceUpdate();
			}

			render(props, state) {
				if (errored) {
					return <p>Error</p>;
				}

				return <Fragment>{props.page === 1 ? <Page1 /> : <Page2 />}</Fragment>;
			}
		}

		act(() => render(<App page={2} />, scratch));
		expect(scratch.innerHTML).to.equal('<p>Load</p>');

		act(() => render(<App page={1} />, scratch));
		expect(spy).toHaveBeenCalledOnce();
		expect(scratch.innerHTML).to.equal('<p>Error</p>');
	});

	it('orders effects effectively', () => {
		const calls = [];
		const GrandChild = ({ id }) => {
			useLayoutEffect(() => {
				calls.push(`${id} - Effect`);
				return () => {
					calls.push(`${id} - Cleanup`);
				};
			}, [id]);
			return <p>{id}</p>;
		};

		const Child = ({ id }) => {
			useLayoutEffect(() => {
				calls.push(`${id} - Effect`);
				return () => {
					calls.push(`${id} - Cleanup`);
				};
			}, [id]);
			return (
				<Fragment>
					<GrandChild id={`${id}-GrandChild-1`} />
					<GrandChild id={`${id}-GrandChild-2`} />
				</Fragment>
			);
		};

		function Parent() {
			useLayoutEffect(() => {
				calls.push('Parent - Effect');
				return () => {
					calls.push('Parent - Cleanup');
				};
			}, []);
			return (
				<div className="App">
					<Child id="Child-1" />
					<div>
						<Child id="Child-2" />
					</div>
					<Child id="Child-3" />
				</div>
			);
		}

		act(() => {
			render(<Parent />, scratch);
		});

		expect(calls).to.deep.equal([
			'Child-1-GrandChild-1 - Effect',
			'Child-1-GrandChild-2 - Effect',
			'Child-1 - Effect',
			'Child-2-GrandChild-1 - Effect',
			'Child-2-GrandChild-2 - Effect',
			'Child-2 - Effect',
			'Child-3-GrandChild-1 - Effect',
			'Child-3-GrandChild-2 - Effect',
			'Child-3 - Effect',
			'Parent - Effect'
		]);
	});

	it('should cancel effects from a disposed render', () => {
		const calls = [];
		const App = () => {
			const [greeting, setGreeting] = useState('bye');

			useLayoutEffect(() => {
				calls.push('doing effect' + greeting);
				return () => {
					calls.push('cleaning up' + greeting);
				};
			}, [greeting]);

			if (greeting === 'bye') {
				setGreeting('hi');
			}

			return <p>{greeting}</p>;
		};

		act(() => {
			render(<App />, scratch);
		});
		expect(calls.length).to.equal(1);
		expect(calls).to.deep.equal(['doing effecthi']);
	});

	it('should not rerun committed effects', () => {
		const calls = [];
		const App = ({ i }) => {
			const [greeting, setGreeting] = useState('hi');

			useLayoutEffect(() => {
				calls.push('doing effect' + greeting);
				return () => {
					calls.push('cleaning up' + greeting);
				};
			}, []);

			if (i === 2) {
				setGreeting('bye');
			}

			return <p>{greeting}</p>;
		};

		act(() => {
			render(<App />, scratch);
		});
		expect(calls.length).to.equal(1);
		expect(calls).to.deep.equal(['doing effecthi']);

		act(() => {
			render(<App i={2} />, scratch);
		});
	});

	it('should not schedule effects that have no change', () => {
		const calls = [];
		let set;
		const App = ({ i }) => {
			const [greeting, setGreeting] = useState('hi');
			set = setGreeting;

			useLayoutEffect(() => {
				calls.push('doing effect' + greeting);
				return () => {
					calls.push('cleaning up' + greeting);
				};
			}, [greeting]);

			if (greeting === 'bye') {
				setGreeting('hi');
			}

			return <p>{greeting}</p>;
		};

		act(() => {
			render(<App />, scratch);
		});
		expect(calls.length).to.equal(1);
		expect(calls).to.deep.equal(['doing effecthi']);

		act(() => {
			set('bye');
		});
		expect(calls.length).to.equal(1);
		expect(calls).to.deep.equal(['doing effecthi']);
	});

	it('should run layout affects after all refs are invoked', () => {
		const calls = [];
		const verifyRef = name => el => {
			calls.push(name);
			expect(document.body.contains(el), name).to.equal(true);
		};

		const App = () => {
			const ref = useRef();
			useLayoutEffect(() => {
				expect(ref.current).to.equalNode(scratch.querySelector('p'));

				calls.push('doing effect');
				return () => {
					calls.push('cleaning up');
				};
			});

			return (
				<div ref={verifyRef('callback ref outer')}>
					<p ref={ref}>
						<span ref={verifyRef('callback ref inner')}>Hi</span>
					</p>
				</div>
			);
		};

		act(() => {
			render(<App />, scratch);
		});
		expect(calls).to.deep.equal([
			'callback ref inner',
			'callback ref outer',
			'doing effect'
		]);
	});

	it('should not have the new DOM in place when cleaning up a swapped child (#1886)', () => {
		const calls = [];

		const Foo = () => {
			useLayoutEffect(
				() => () => calls.push(`foo cleanup: ${scratch.innerHTML}`),
				[]
			);
			return <p>Foo</p>;
		};

		const Bar = () => {
			useLayoutEffect(() => {
				calls.push(`bar effect: ${scratch.innerHTML}`);
			}, []);
			return <p>Bar</p>;
		};

		const App = ({ page }) => (page === 0 ? <Foo /> : <Bar />);

		act(() => render(<App page={0} />, scratch));
		act(() => render(<App page={1} />, scratch));

		expect(calls).to.deep.equal([
			'foo cleanup: <p>Foo</p>',
			'bar effect: <p>Bar</p>'
		]);
	});

	// A layout effect can synchronously unmount components that are still
	// waiting in the same commit queue. Their queued effects must not attach
	// to the destroyed instances, and their cleanups must run exactly once.
	it('should not attach pending effects of a component unmounted mid-commit', () => {
		const bEffect = vi.fn();
		const bCleanup = vi.fn();
		let appStep;

		function A({ step }) {
			useLayoutEffect(() => {
				if (step === 1) render(null, scratch);
			}, [step]);
			return <p>A{step}</p>;
		}

		function B({ step }) {
			const [s, setS] = useState(0);
			useLayoutEffect(() => {
				bEffect();
				return () => {
					bCleanup();
					// Dispatches to a destroyed instance are rejected.
					setS(1);
				};
			}, [step]);
			return <p>B{s}</p>;
		}

		function App() {
			const [step, setStep] = useState(0);
			appStep = setStep;
			return (
				<Fragment>
					<A step={step} />
					<B step={step} />
				</Fragment>
			);
		}

		render(<App />, scratch);
		expect(bEffect).toHaveBeenCalledTimes(1);

		act(() => appStep(1));

		expect(bCleanup).toHaveBeenCalledTimes(1);
		expect(bEffect).toHaveBeenCalledTimes(1);
		expect(scratch.innerHTML).to.equal('');
	});

	it('should isolate cleanup errors when unmounting mid-commit', () => {
		const cCleanup = vi.fn();
		const errors = [];

		function A({ step }) {
			useLayoutEffect(() => {
				if (step === 1) render(null, scratch);
			}, [step]);
			return <p>A{step}</p>;
		}

		function B() {
			useLayoutEffect(
				() => () => {
					throw new Error('cleanup boom');
				},
				[]
			);
			return <p>B</p>;
		}

		function C() {
			useLayoutEffect(() => cCleanup, []);
			return <p>C</p>;
		}

		let app;
		class App extends Component {
			constructor(props) {
				super(props);
				app = this;
				this.state = { step: 0 };
			}

			componentDidCatch(err) {
				errors.push(err);
				this.forceUpdate();
			}

			render(props, state) {
				return (
					<Fragment>
						<A step={state.step} />
						<B />
						<C />
					</Fragment>
				);
			}
		}

		render(<App />, scratch);

		act(() => app.setState({ step: 1 }));

		// The throwing cleanup neither escaped nor stopped the other
		// components' cleanups; the boundary observed the error.
		expect(errors).to.have.length(1);
		expect(errors[0].message).to.equal('cleanup boom');
		expect(cCleanup).toHaveBeenCalledTimes(1);
		expect(scratch.innerHTML).to.equal('');
	});

	it('should still apply cleanup dispatches to mounted components', () => {
		let setB, setShow;

		function A() {
			useLayoutEffect(() => () => setB('updated'), []);
			return <p>A</p>;
		}

		function B() {
			const [label, setLabel] = useState('initial');
			setB = setLabel;
			return <p>{label}</p>;
		}

		function App() {
			const [show, setShow_] = useState(true);
			setShow = setShow_;
			return (
				<Fragment>
					{show && <A />}
					<B />
				</Fragment>
			);
		}

		render(<App />, scratch);
		act(() => setShow(false));

		expect(scratch.innerHTML).to.equal('<p>updated</p>');
	});

	it('should ignore setState dispatched after unmount', () => {
		let setS;

		function Comp() {
			const [s, setState] = useState(0);
			setS = setState;
			return <p>{s}</p>;
		}

		render(<Comp />, scratch);
		render(null, scratch);

		expect(() => act(() => setS(1))).not.toThrow();
		expect(scratch.innerHTML).to.equal('');
	});
});
