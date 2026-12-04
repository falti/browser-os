// The one piece of Node the tests use, declared here to spare the project all of @types/node.
declare module 'node:vm' {
  const vm: {
    runInNewContext(code: string, context: object, options?: { filename?: string }): unknown;
  };
  export default vm;
}
