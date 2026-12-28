import { CurrentRowModel, TYPEAHEAD_RESET_MS } from './current-row-model';

describe('CurrentRowModel', () => {
    let model: CurrentRowModel;

    function load(...names: string[]): void {
        model.sync(names.map(n => `id-${n}`), names);
    }

    beforeEach(() => {
        model = new CurrentRowModel();
    });

    it('makes the first row current when rows first arrive', () => {
        load('a', 'b');
        expect(model.current).toBe('id-a');
        expect(model.currentIndex).toBe(0);
    });

    it('has no current row while the list is empty', () => {
        load();
        expect(model.current).toBeNull();
        expect(model.currentIndex).toBe(-1);
    });

    it('keeps the same item current when the rows are re-sorted', () => {
        load('a', 'b', 'c');
        model.moveTo(1);
        load('c', 'b', 'a');
        expect(model.current).toBe('id-b');
        expect(model.currentIndex).toBe(1);
        load('b', 'c', 'a');
        expect(model.currentIndex).toBe(0);
    });

    it('hands over to the row now at its index when the current item goes', () => {
        load('a', 'b', 'c');
        model.moveTo(1);
        load('a', 'c');
        expect(model.current).toBe('id-c');
    });

    it('hands over to the last row when the current last item goes', () => {
        load('a', 'b', 'c');
        model.moveTo(2);
        load('a', 'b');
        expect(model.current).toBe('id-b');
    });

    it('comes back to the same place when a listing empties and refills', () => {
        load('a', 'b', 'c');
        model.moveTo(2);
        load();
        load('x', 'y', 'z');
        expect(model.current).toBe('id-z');
    });

    it('keeps the same item when a listing empties and refills with it', () => {
        load('a', 'b', 'c');
        model.moveTo(1);
        load();
        load('x', 'a', 'y', 'b');
        expect(model.current).toBe('id-b');
    });

    it('starts from the first row after a reset', () => {
        load('a', 'b', 'c');
        model.moveTo(2);
        model.reset();
        load('x', 'y', 'z');
        expect(model.current).toBe('id-x');
    });

    it('forgets the item it held through an empty listing after a reset', () => {
        load('a', 'b', 'c');
        model.moveTo(2);
        load();
        model.reset();
        load('a', 'b', 'c');
        expect(model.current).toBe('id-a');
    });

    it('moves to a preferred item once a listing holds it', () => {
        load('a', 'b', 'c');
        model.moveTo(1);
        model.prefer('id-z');
        load('a', 'c');
        expect(model.current).toBe('id-c');
        load('a', 'c', 'z');
        expect(model.current).toBe('id-z');
        expect(model.currentIndex).toBe(2);
        load('z', 'a', 'c');
        expect(model.current).toBe('id-z');
    });

    it('says when a listing brought the preferred item', () => {
        load('a');
        model.prefer('id-z');
        expect(model.sync(['id-a'], ['a'])).toBe(false);
        expect(model.sync(['id-a', 'id-z'], ['a', 'z'])).toBe(true);
        expect(model.sync(['id-a', 'id-z'], ['a', 'z'])).toBe(false);
    });

    describe('click ranges', () => {
        beforeEach(() => { load('a', 'b', 'c', 'd', 'e'); });

        it('runs from the row last landed on to the clicked row, either way', () => {
            model.moveTo(1);
            expect(model.rangeTo(3)).toEqual([1, 2, 3]);
            expect(model.current).toBe('id-d');
            expect(model.rangeTo(0)).toEqual([1, 0]);
        });

        it('starts from the current row before anything moved', () => {
            expect(model.rangeTo(2)).toEqual([0, 1, 2]);
        });

        it('starts from where a Shift+arrow run started', () => {
            model.moveTo(1);
            model.endRun();
            model.extend(1, () => false, () => true);
            model.extend(1, () => false, () => true);
            model.endRun();
            expect(model.rangeTo(4)).toEqual([1, 2, 3, 4]);
        });

        it('falls back to the current row once the anchor is no longer listed', () => {
            model.moveTo(1);
            model.moveTo(3);
            load('a', 'c', 'd', 'e');
            model.moveTo(0);
            load('c', 'd', 'e');
            expect(model.rangeTo(2)).toEqual([0, 1, 2]);
        });

        it('starts a Shift+arrow run\'s anchor afresh once the anchor row is gone', () => {
            model.moveTo(1);
            load('a', 'c', 'd', 'e');
            model.extend(1, () => false, () => true);
            model.endRun();
            expect(model.rangeTo(3)).toEqual([1, 2, 3]);
        });

        it('ignores an index outside the rows', () => {
            expect(model.rangeTo(-1)).toEqual([]);
            expect(model.rangeTo(9)).toEqual([]);
        });

        it('forgets the anchor on a reset', () => {
            model.moveTo(3);
            model.reset();
            load('a', 'b', 'c');
            expect(model.rangeTo(1)).toEqual([0, 1]);
        });
    });

    it('drops a preferred item once the user moves', () => {
        load('a', 'b');
        model.prefer('id-z');
        model.moveTo(1);
        load('a', 'b', 'z');
        expect(model.current).toBe('id-b');
    });

    it('drops a preferred item on a reset', () => {
        load('a', 'b');
        model.prefer('id-z');
        model.reset();
        load('a', 'b', 'z');
        expect(model.current).toBe('id-a');
    });

    it('clamps moves at both ends', () => {
        load('a', 'b');
        model.moveBy(5);
        expect(model.current).toBe('id-b');
        model.moveBy(-5);
        expect(model.current).toBe('id-a');
    });

    it('ignores an id it does not hold', () => {
        load('a', 'b');
        model.setCurrent('nope');
        expect(model.current).toBe('id-a');
        model.setCurrent('id-b');
        expect(model.current).toBe('id-b');
    });

    describe('jump by typing', () => {
        beforeEach(() => { load('apple', 'Banana', 'blueberry', 'cherry'); });

        it('jumps to the next row starting with the typed letter, ignoring case', () => {
            expect(model.type('b', 0)).toBe(true);
            expect(model.current).toBe('id-Banana');
        });

        it('moves past the current row on a first letter, so repeating it cycles', () => {
            model.type('b', 0);
            model.type('b', 2 * TYPEAHEAD_RESET_MS);
            expect(model.current).toBe('id-blueberry');
        });

        it('cycles when the same letter is pressed again quickly', () => {
            model.type('b', 0);
            expect(model.type('b', 100)).toBe(true);
            expect(model.current).toBe('id-blueberry');
            model.type('b', 200);
            expect(model.current).toBe('id-Banana');
        });

        it('returns false when the list is empty', () => {
            load();
            expect(model.type('a', 0)).toBe(false);
        });

        it('refines from the current row while the text is building', () => {
            model.type('b', 0);
            model.type('l', 10);
            expect(model.current).toBe('id-blueberry');
        });

        it('wraps round to the top', () => {
            model.moveTo(3);
            model.type('a', 0);
            expect(model.current).toBe('id-apple');
        });

        it('stays put when nothing matches', () => {
            expect(model.type('z', 0)).toBe(false);
            expect(model.current).toBe('id-apple');
        });

        it('starts again after a pause', () => {
            model.type('b', 0);
            expect(model.isTyping(TYPEAHEAD_RESET_MS)).toBe(true);
            expect(model.isTyping(TYPEAHEAD_RESET_MS + 1)).toBe(false);
            model.type('c', TYPEAHEAD_RESET_MS + 1);
            expect(model.current).toBe('id-cherry');
        });

        it('stops building after endTyping', () => {
            model.type('b', 0);
            model.endTyping();
            expect(model.isTyping(1)).toBe(false);
        });
    });

    describe('Shift runs', () => {
        let ticked: Set<number>;
        let untickable: Set<number>;

        function extend(delta: number) {
            const plan = model.extend(delta, i => ticked.has(i), i => !untickable.has(i));
            plan.tick.forEach(i => ticked.add(i));
            plan.untick.forEach(i => ticked.delete(i));
            return plan;
        }

        beforeEach(() => {
            load('a', 'b', 'c', 'd');
            ticked = new Set();
            untickable = new Set();
        });

        it('ticks the starting row and each row passed', () => {
            extend(1);
            extend(1);
            expect([...ticked].sort((a, b) => a - b)).toEqual([0, 1, 2]);
            expect(model.currentIndex).toBe(2);
        });

        it('unticks rows it ticked when going back', () => {
            extend(1);
            extend(1);
            extend(-1);
            expect([...ticked].sort((a, b) => a - b)).toEqual([0, 1]);
        });

        it('leaves rows that were ticked before the run alone when going back', () => {
            ticked.add(1);
            extend(1);
            extend(-1);
            expect([...ticked].sort((a, b) => a - b)).toEqual([0, 1]);
        });

        it('ticks on the other side once it crosses the start', () => {
            model.moveTo(2);
            extend(1);
            extend(-1);
            extend(-1);
            expect([...ticked].sort((a, b) => a - b)).toEqual([1, 2]);
        });

        it('passes over rows that cannot be ticked', () => {
            untickable.add(1);
            extend(1);
            extend(1);
            expect([...ticked].sort((a, b) => a - b)).toEqual([0, 2]);
        });

        it('changes nothing at the edge', () => {
            model.moveTo(3);
            extend(1);
            const plan = extend(1);
            expect(plan).toEqual({ tick: [], untick: [], restore: [] });
        });

        it('starts a fresh run after endRun', () => {
            extend(1);
            model.endRun();
            extend(-1);
            expect([...ticked].sort((a, b) => a - b)).toEqual([0, 1]);
        });

        describe('onto a folder whose tick covers its rows', () => {
            const isTicked = (i: number) => ticked.has(i) || (i > 0 && ticked.has(0));
            const tickable = (i: number) => !(i > 0 && ticked.has(0));

            function extendInTree(delta: number) {
                const plan = model.extend(delta, isTicked, tickable);
                plan.untick.forEach(i => ticked.delete(i));
                plan.tick.forEach(i => ticked.add(i));
                if (ticked.has(0)) {
                    [1, 2, 3, 4].forEach(i => ticked.delete(i));
                }
                plan.restore.filter(i => !isTicked(i) && tickable(i)).forEach(i => ticked.add(i));
            }

            it('gives back the rows the folder covered when going back off it', () => {
                load('p', 'p/a', 'p/b', 'p/c', 'p/d');
                ticked.add(3);
                model.moveTo(2);
                extendInTree(-1);
                extendInTree(-1);
                expect([...ticked]).toEqual([0]);
                extendInTree(1);
                expect([...ticked].sort((a, b) => a - b)).toEqual([1, 2, 3]);
            });
        });
    });
});
