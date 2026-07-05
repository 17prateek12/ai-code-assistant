export class PriorityQueue<T> {
    private items: { element: T; priority: number }[] = [];

    enqueue(element: T, priority: number): void {
        const queueElement = { element, priority };
        let added = false;

        for (let i = 0; i < this.items.length; i++) {
            // Higher priority gets dequeued first
            if (queueElement.priority > this.items[i].priority) {
                this.items.splice(i, 0, queueElement);
                added = true;
                break;
            }
        }

        if (!added) {
            this.items.push(queueElement);
        }
    }

    dequeue(): T | undefined {
        const item = this.items.shift();
        return item ? item.element : undefined;
    }

    peek(): T | undefined {
        return this.items[0]?.element;
    }

    peekPriority(): number | undefined {
        return this.items[0]?.priority;
    }

    isEmpty(): boolean {
        return this.items.length === 0;
    }

    size(): number {
        return this.items.length;
    }

    clear(): void {
        this.items = [];
    }

    has(element: T, equalityCheck?: (a: T, b: T) => boolean): boolean {
        const check = equalityCheck || ((a, b) => a === b);
        return this.items.some(item => check(item.element, element));
    }
}
