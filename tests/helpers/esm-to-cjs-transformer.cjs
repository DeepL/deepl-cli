'use strict';

// Jest transform for the ESM-only packages allowed through
// transformIgnorePatterns in jest.config.js. Compiles them to CommonJS, the
// same way ts-jest compiles JavaScript under node_modules, and also rewrites
// `import.meta.url`, which ts-jest leaves as-is and which is a syntax error in
// CommonJS. @mswjs/interceptors (used by nock) reads it to locate its bundled
// WASM HTTP parser.

const ts = require('typescript');

function importMetaUrlTransformer(context) {
  const { factory } = context;
  const fileUrl = () =>
    factory.createPropertyAccessExpression(
      factory.createCallExpression(
        factory.createPropertyAccessExpression(
          factory.createCallExpression(
            factory.createIdentifier('require'),
            undefined,
            [factory.createStringLiteral('node:url')]
          ),
          'pathToFileURL'
        ),
        undefined,
        [factory.createIdentifier('__filename')]
      ),
      'href'
    );
  const visit = (node) => {
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isMetaProperty(node.expression) &&
      node.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
      node.name.text === 'url'
    ) {
      return fileUrl();
    }
    return ts.visitEachChild(node, visit, context);
  };
  return (sourceFile) => ts.visitNode(sourceFile, visit);
}

module.exports = {
  process(sourceText, sourcePath) {
    const { outputText, sourceMapText } = ts.transpileModule(sourceText, {
      // A .mjs file name makes TypeScript keep ESM syntax.
      fileName: sourcePath.replace(/\.mjs$/, '.js'),
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
        allowJs: true,
        sourceMap: true,
      },
      transformers: { before: [importMetaUrlTransformer] },
    });
    return { code: outputText, map: sourceMapText };
  },
};
