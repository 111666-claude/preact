import {
	render,
	createElement,
	createContext,
	createRef,
	forwardRef,
	findDOMNode,
	Component,
	Fragment,
	useState
} from 'preact/compat';
import { setupScratch, teardown } from '../../../test/_util/helpers';
import { setupRerender, act } from 'preact/test-utils';
import { vi } from 'vitest';

/**
 * Regression coverage for the compat combination of `forwardRef`,
 * `createContext` Providers and class components:
 *
 * - a ref to a class instance is detached/cleared on unmount even when it is
 *   reached through a forwardRef wrapper and a Provider;
 * - a callback ref's returned cleanup runs exactly once;
 * - context reads track the nearest Provider value across commits;
 * - a ref cleanup failure reaches a surviving error boundary without
 *   preventing sibling cleanups.
 */
describe('UID1159 forwardRef + Provider + class commit coherence', () => {
	/** @type {HTMLDivElement} */
	let scratch;
	/** @type {() => void} */
	let rerender;

	beforeEach(() => {
		scratch = setupScratch();
		rerender = setupRerender();
	});

	afterEach(() => {
		teardown(scratch);
	});

	it('clears an object ref to a class reached through forwardRef and a Provider on unmount', () => {
		const Ctx = createContext(0);
		class Inner extends Component {
			render() {
				return <div>inner</div>;
			}
		}
		const Forward = forwardRef((props, ref) => <Inner ref={ref} />);
		const ref = createRef();

		render(
			<Ctx.Provider value={1}>
				<Forward ref={ref} />
			</Ctx.Provider>,
			scratch
		);
		expect(ref.current).to.be.instanceOf(Inner);

		render(
			<Ctx.Provider value={2}>
				<Forward ref={ref} />
			</Ctx.Provider>,
			scratch
		);
		expect(ref.current).to.be.instanceOf(Inner);

		render(null, scratch);
		expect(ref.current).to.equal(null);
	});

	it('clears an object ref to a class component on unmount', () => {
		class Foo extends Component {
			render() {
				return <div />;
			}
		}

		const ref = createRef();
		render(<Foo ref={ref} />, scratch);
		expect(ref.current).to.be.instanceOf(Foo);

		render(<span />, scratch);
		expect(ref.current).to.equal(null);
	});

	it('does not clear an object ref that moved to another class component', () => {
		class Foo extends Component {
			render() {
				return <div />;
			}
		}
		class Bar extends Component {
			render() {
				return <span />;
			}
		}

		const ref = createRef();
		render(<Foo ref={ref} />, scratch);
		expect(ref.current).to.be.instanceOf(Foo);

		render([<Bar key="bar" ref={ref} />, <Foo key="foo" />], scratch);
		expect(ref.current).to.be.instanceOf(Bar);

		render(<Bar key="bar" ref={ref} />, scratch);
		expect(ref.current).to.be.instanceOf(Bar);
	});

	it('clears a ref to a class component that stores its DOM node', () => {
		class Button extends Component {
			render() {
				return <button />;
			}
		}

		let node = null;
		const objectRef = {
			get current() {
				return node;
			},
			set current(instance) {
				node = findDOMNode(instance);
			}
		};
		let cleanups = 0;
		function functionRef(instance) {
			functionRef.current = findDOMNode(instance);
			return () => cleanups++;
		}

		render(
			[
				<Button key="a" ref={objectRef} />,
				<Button key="b" ref={functionRef} />
			],
			scratch
		);
		expect(objectRef.current).to.equal(scratch.firstChild);

		render(null, scratch);
		expect(objectRef.current).to.equal(null);
		expect(cleanups).to.equal(1);
	});

	it('runs a returned callback-ref cleanup exactly once when the integrated tree unmounts', () => {
		const Ctx = createContext(0);
		const log = [];
		class Inner extends Component {
			render() {
				return <div>inner</div>;
			}
		}
		const Forward = forwardRef((props, ref) => <Inner ref={ref} />);
		const refCb = inst => {
			log.push('attach:' + (inst ? inst.constructor.name : 'null'));
			return () => log.push('cleanup');
		};

		render(
			<Ctx.Provider value={1}>
				<Forward ref={refCb} />
			</Ctx.Provider>,
			scratch
		);
		expect(log).to.deep.equal(['attach:Inner']);

		render(null, scratch);
		expect(log).to.deep.equal(['attach:Inner', 'cleanup']);

		// A second teardown must not invoke the cleanup again.
		render(null, scratch);
		expect(log).to.deep.equal(['attach:Inner', 'cleanup']);
	});

	it('keeps a class contextType consumer in sync with Provider values through forwardRef', () => {
		const Ctx = createContext('old');
		const seen = [];
		class Reader extends Component {
			static contextType = Ctx;
			render() {
				seen.push(this.context);
				return <span>{this.context}</span>;
			}
		}
		const Forward = forwardRef((props, ref) => <Reader ref={ref} />);
		const ref = createRef();

		render(
			<Ctx.Provider value="first">
				<Forward ref={ref} />
			</Ctx.Provider>,
			scratch
		);
		expect(scratch.textContent).to.equal('first');
		expect(ref.current).to.be.instanceOf(Reader);

		// A full re-render with a new Provider value reuses the instance.
		render(
			<Ctx.Provider value="second">
				<Forward ref={ref} />
			</Ctx.Provider>,
			scratch
		);
		expect(scratch.textContent).to.equal('second');
		expect(seen[seen.length - 1]).to.equal('second');
		expect(ref.current).to.be.instanceOf(Reader);

		// A setState-driven Provider update drains through the rerender queue.
		let setValue;
		class StatefulProvider extends Component {
			constructor(props) {
				super(props);
				this.state = { value: 'third' };
				setValue = v => this.setState({ value: v });
			}
			render() {
				return (
					<Ctx.Provider value={this.state.value}>
						{this.props.children}
					</Ctx.Provider>
				);
			}
		}

		render(
			<StatefulProvider>
				<Forward ref={ref} />
			</StatefulProvider>,
			scratch
		);
		expect(scratch.textContent).to.equal('third');
		expect(ref.current).to.be.instanceOf(Reader);

		act(() => setValue('fourth'));
		expect(scratch.textContent).to.equal('fourth');
		expect(ref.current).to.be.instanceOf(Reader);

		setValue('fifth');
		rerender();
		expect(scratch.textContent).to.equal('fifth');
		expect(ref.current).to.be.instanceOf(Reader);

		render(null, scratch);
		expect(ref.current).to.equal(null);
	});

	it('propagates nested Provider values by the nearest valid provider', () => {
		const Ctx = createContext('default');
		class Reader extends Component {
			static contextType = Ctx;
			render() {
				return <i>{this.context}</i>;
			}
		}
		const Forward = forwardRef((props, ref) => <Reader ref={ref} />);
		const ref = createRef();
		let setOuter, setInner, setShowInner;

		const Outer = ({ children }) => {
			const [value, setValue] = useState('outer-1');
			setOuter = setValue;
			return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
		};
		const Inner = ({ children }) => {
			const [value, setValue] = useState('inner-1');
			setInner = setValue;
			return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
		};
		function App() {
			const [showInner, setShow] = useState(true);
			setShowInner = setShow;
			return (
				<Outer>
					{showInner ? (
						<Inner>
							<Forward ref={ref} />
						</Inner>
					) : (
						<Forward ref={ref} />
					)}
				</Outer>
			);
		}

		render(<App />, scratch);
		expect(scratch.textContent).to.equal('inner-1');
		expect(ref.current).to.be.instanceOf(Reader);

		act(() => setOuter('outer-2'));
		// The inner Provider still shadows the outer value.
		expect(scratch.textContent).to.equal('inner-1');

		act(() => setInner('inner-2'));
		expect(scratch.textContent).to.equal('inner-2');

		// Removing the nearest Provider falls back to the outer value.
		act(() => setShowInner(false));
		expect(scratch.textContent).to.equal('outer-2');
		expect(ref.current).to.be.instanceOf(Reader);

		act(() => setOuter('outer-3'));
		expect(scratch.textContent).to.equal('outer-3');

		render(null, scratch);
		expect(ref.current).to.equal(null);
	});

	it('reports a throwing ref cleanup to a surviving boundary and runs sibling cleanups', () => {
		const Ctx = createContext('v');
		const errors = [];
		const siblingCleanup = vi.fn();

		class Boundary extends Component {
			state = { failed: false };
			static getDerivedStateFromError() {
				return { failed: true };
			}
			componentDidCatch(error) {
				errors.push(error.message);
			}
			render() {
				return this.state.failed ? (
					<div>boundary-fallback</div>
				) : (
					this.props.children
				);
			}
		}
		class Item extends Component {
			render() {
				return <div>{this.props.name}</div>;
			}
		}
		const Forward = forwardRef((props, ref) => (
			<Item ref={ref} name={props.name} />
		));

		let setStep;
		function App() {
			const [step, set] = useState(0);
			setStep = set;
			return (
				<Ctx.Provider value="next">
					<Boundary>
						{step === 0 ? (
							<Fragment>
								<Forward
									name="bad"
									ref={() => () => {
										throw new Error('ref-cleanup-boom');
									}}
								/>
								<Item name="good" ref={() => () => siblingCleanup()} />
							</Fragment>
						) : (
							<Item name="kept" />
						)}
					</Boundary>
				</Ctx.Provider>
			);
		}

		render(<App />, scratch);
		expect(errors).to.have.length(0);

		act(() => setStep(1));

		expect(siblingCleanup).toHaveBeenCalledTimes(1);
		expect(errors).to.deep.equal(['ref-cleanup-boom']);
		expect(scratch.textContent).to.equal('boundary-fallback');
	});

	it('keeps ref callbacks on the live instance when value and identity change in one commit', () => {
		const Ctx = createContext('v0');
		const log = [];
		class Reader extends Component {
			static contextType = Ctx;
			render() {
				return <output>reader:{this.context}</output>;
			}
		}
		class ClassA extends Component {
			render() {
				return <div>A</div>;
			}
		}
		class ClassB extends Component {
			render() {
				return <div>B</div>;
			}
		}
		const ReaderForward = forwardRef((props, ref) => <Reader ref={ref} />);
		const readerRef = createRef();

		function refLog(name, node) {
			log.push(name + ':' + (node ? node.constructor.name : 'null'));
		}

		let setStep;
		function App() {
			const [step, set] = useState(0);
			setStep = set;
			return (
				<Ctx.Provider value={step === 0 ? 'one' : 'two'}>
					<ReaderForward ref={readerRef} />
					{step === 0 ? (
						<ClassA ref={node => refLog('A', node)} />
					) : (
						<ClassB ref={node => refLog('B', node)} />
					)}
				</Ctx.Provider>
			);
		}

		render(<App />, scratch);
		expect(scratch.textContent).to.contain('reader:one');
		expect(readerRef.current).to.be.instanceOf(Reader);
		expect(log).to.deep.equal(['A:ClassA']);

		act(() => setStep(1));
		expect(scratch.textContent).to.contain('reader:two');
		expect(readerRef.current).to.be.instanceOf(Reader);
		expect(log).to.deep.equal(['A:ClassA', 'A:null', 'B:ClassB']);

		act(() => setStep(0));
		expect(scratch.textContent).to.contain('reader:one');
		expect(readerRef.current).to.be.instanceOf(Reader);
		expect(log).to.deep.equal([
			'A:ClassA',
			'A:null',
			'B:ClassB',
			'B:null',
			'A:ClassA'
		]);

		render(null, scratch);
		expect(readerRef.current).to.equal(null);
	});
});
