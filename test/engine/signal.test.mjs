// 엔진의 작은 도구: 소식 알리기(Signal), 잠깐 뒤 한 번 하기(DelayedTask), 뒷정리 모음(Teardown).

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { compiled } from './helpers.mjs';

const { Signal, DelayedTask, Teardown, runEach } = await import(compiled('sessionHub/common/signal.js'));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

describe('엔진 도구', () => {

	test('Signal: 듣는 쪽 모두에 보내고, 그만 들으면 빠지고, 한 쪽이 실패해도 나머지는 받는다', () => {
		const signal = new Signal();
		const got = [];
		const stopA = signal.listen(value => got.push(`a${value}`));
		signal.listen(() => { throw new Error('일부러'); });
		signal.listen(value => got.push(`c${value}`));
		const error = console.error;
		console.error = () => { };
		try {
			signal.send(1);
			stopA();
			stopA();
			signal.send(2);
		} finally {
			console.error = error;
		}
		assert.deepEqual(got, ['a1', 'c1', 'c2']);
		signal.close();
		signal.send(3);
		const late = signal.listen(() => got.push('late'));
		late();
		signal.send(4);
		assert.deepEqual(got, ['a1', 'c1', 'c2'], '닫은 뒤로는 보내지 않는다');
	});

	test('Signal: 보내는 도중에 듣기를 그만두거나 새로 들어도 이번 소식은 처음 목록대로 간다', () => {
		const signal = new Signal();
		const got = [];
		let stopB;
		signal.listen(() => {
			got.push('a');
			stopB();
			signal.listen(() => got.push('new'));
		});
		stopB = signal.listen(() => got.push('b'));
		signal.send();
		assert.deepEqual(got, ['a', 'b']);
	});

	test('Signal: 같은 함수를 두 번 들으면 두 번 받고, 그만 듣기는 하나씩 뺀다', () => {
		const signal = new Signal();
		let count = 0;
		const listener = () => count++;
		const first = signal.listen(listener);
		signal.listen(listener);
		signal.send();
		first();
		signal.send();
		assert.equal(count, 3);
	});

	test('DelayedTask: 다시 부르면 처음부터 세고, runNow 는 기다리던 일만 바로 한다', async () => {
		let runs = 0;
		const task = new DelayedTask(() => runs++, 30);
		task.start();
		await wait(15);
		task.start();
		await wait(20);
		assert.equal(runs, 0, '다시 걸면 기다림을 처음부터 센다');
		assert.equal(task.waiting, true);
		await wait(30);
		assert.equal(runs, 1);
		assert.equal(task.waiting, false);
		task.runNow();
		assert.equal(runs, 1, '기다리는 일이 없으면 하지 않는다');
		task.start();
		task.runNow();
		assert.equal(runs, 2);
		task.start();
		task.close();
		await wait(45);
		assert.equal(runs, 2, '거둔 일은 하지 않는다');
	});

	test('Teardown: 나중에 넣은 것부터 하고, 한 번만 하고, 끝난 뒤 넣은 것은 바로 한다', () => {
		const order = [];
		const teardown = new Teardown();
		teardown.add(() => order.push(1));
		teardown.add(() => { throw new Error('일부러'); });
		const signal = teardown.hold(new Signal());
		let heard = 0;
		signal.listen(() => heard++);
		teardown.add(() => order.push(3));
		assert.equal(teardown.done, false);
		teardown.run();
		teardown.run();
		assert.deepEqual(order, [3, 1]);
		assert.equal(teardown.done, true);
		signal.send();
		assert.equal(heard, 0, 'hold 로 넣은 것은 닫힌다');
		teardown.add(() => order.push(4));
		assert.deepEqual(order, [3, 1, 4]);
	});

	test('runEach: 하나가 실패해도 나머지를 차례로 하고, 실패는 알린다', () => {
		const order = [];
		const errors = [];
		runEach([
			() => order.push(1),
			() => { throw new Error('저장 실패'); },
			() => order.push(3),
		], error => errors.push(error.message));
		assert.deepEqual(order, [1, 3]);
		assert.deepEqual(errors, ['저장 실패']);
		// 알리기가 실패해도 다음 일을 한다.
		runEach([() => { throw new Error('a'); }, () => order.push(4)], () => { throw new Error('알리기 실패'); });
		assert.deepEqual(order, [1, 3, 4]);
	});
});
