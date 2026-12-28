export class NameTakenError extends Error {
    constructor(takenName: string) {
        super(`A file or folder named ${takenName} already exists here`);
        this.name = 'NameTakenError';
    }
}
