export class Queue<T> {
    private storage: T[] = [];

    constructor(private capacity: number = Infinity) {
    }

    enqueue(items: T[]): void {
        if (this.size() === this.capacity) {
            throw Error("Queue has reached max capacity, you cannot add more items");
        }
        this.storage.push(...items);
    }

    dequeue(): T | undefined {
        return this.storage.shift();
    }

    size(): number {
        return this.storage.length;
    }

    dequeueMultiple(n: number): T[] {
        const objs: T[] = []
        for (let i = 0; i < n; i++) {
            const obj = this.storage.shift();
            if (obj) {
                objs.push(obj)
            }
            else break;
        }
        return objs;
    };
}
