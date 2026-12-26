/**
 * A class instance whose methods are standalone jest mocks. Unlike
 * `jest.Mocked<T>`, the members are properties rather than class methods, so
 * passing one to `expect()` does not detach a method from its `this`.
 */
export type MethodMocks<T> = {
  [K in keyof T as T[K] extends (...args: any[]) => any
    ? K
    : never]: T[K] extends (...args: infer A) => infer R
    ? jest.Mock<R, A>
    : never;
};
