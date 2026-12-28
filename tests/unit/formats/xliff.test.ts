import { createDefaultRegistry } from '../../../src/formats/index';
import { XliffFormatParser } from '../../../src/formats/xliff';
import type { TranslatedEntry } from '../../../src/formats/format';

const parser = new XliffFormatParser();

describe('xliff parser', () => {
  it('should be registered in the default registry', async () => {
    const registry = await createDefaultRegistry();
    const extensions = registry.getSupportedExtensions();
    expect(extensions.length).toBeGreaterThan(0);
  });

  describe('reconstruct removes deleted keys', () => {
    it('should remove trans-units not in entries for v1.2', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2">
  <file source-language="en" target-language="de">
    <body>
      <trans-unit id="greeting">
        <source>Hello</source>
        <target>Hallo</target>
      </trans-unit>
      <trans-unit id="farewell">
        <source>Goodbye</source>
        <target>Tschüss</target>
      </trans-unit>
      <trans-unit id="deleted">
        <source>Remove me</source>
        <target>Entferne mich</target>
      </trans-unit>
    </body>
  </file>
</xliff>`;
      const entries: TranslatedEntry[] = [
        { key: 'greeting', value: 'Hello', translation: 'Hallo' },
        { key: 'farewell', value: 'Goodbye', translation: 'Tschüss' },
      ];
      const result = parser.reconstruct(xliff, entries);
      expect(result).toContain('trans-unit id="greeting"');
      expect(result).toContain('trans-unit id="farewell"');
      expect(result).not.toContain('trans-unit id="deleted"');
      expect(result).not.toContain('Remove me');
    });

    it('should remove units not in entries for v2.0', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<xliff xmlns="urn:oasis:names:tc:xliff:document:2.0" version="2.0" srcLang="en" trgLang="de">
  <file id="f1">
    <unit id="greeting">
      <segment>
        <source>Hello</source>
        <target>Hallo</target>
      </segment>
    </unit>
    <unit id="deleted">
      <segment>
        <source>Remove me</source>
        <target>Entferne mich</target>
      </segment>
    </unit>
  </file>
</xliff>`;
      const entries: TranslatedEntry[] = [
        { key: 'greeting', value: 'Hello', translation: 'Hallo' },
      ];
      const result = parser.reconstruct(xliff, entries);
      expect(result).toContain('unit id="greeting"');
      expect(result).not.toContain('unit id="deleted"');
      expect(result).not.toContain('Remove me');
    });
  });

  describe('namespace-prefixed elements', () => {
    it('should extract from XLIFF v2.0 with namespace-prefixed elements', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<xliff:xliff xmlns:xliff="urn:oasis:names:tc:xliff:document:2.0" version="2.0" srcLang="en" trgLang="de">
  <xliff:file id="f1">
    <xliff:unit id="greeting">
      <xliff:segment>
        <xliff:source>Hello</xliff:source>
        <xliff:target>Hallo</xliff:target>
      </xliff:segment>
    </xliff:unit>
  </xliff:file>
</xliff:xliff>`;
      const entries = parser.extract(xliff);
      expect(entries).toHaveLength(1);
      expect(entries[0]!.key).toBe('greeting');
      expect(entries[0]!.value).toBe('Hello');
    });

    it('should reconstruct XLIFF v2.0 with namespace-prefixed elements', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<xliff:xliff xmlns:xliff="urn:oasis:names:tc:xliff:document:2.0" version="2.0" srcLang="en" trgLang="de">
  <xliff:file id="f1">
    <xliff:unit id="greeting">
      <xliff:segment>
        <xliff:source>Hello</xliff:source>
        <xliff:target>Hallo</xliff:target>
      </xliff:segment>
    </xliff:unit>
  </xliff:file>
</xliff:xliff>`;
      const entries: TranslatedEntry[] = [
        { key: 'greeting', value: 'Hello', translation: 'Bonjour' },
      ];
      const result = parser.reconstruct(xliff, entries);
      expect(result).toContain('<xliff:target>Bonjour</xliff:target>');
      expect(result).toContain('xliff:unit id="greeting"');
    });

    it('should extract from XLIFF v1.2 with namespace-prefixed elements', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<x:xliff version="1.2" xmlns:x="urn:oasis:names:tc:xliff:document:1.2">
  <x:file source-language="en" target-language="de">
    <x:body>
      <x:trans-unit id="msg1">
        <x:source>Welcome</x:source>
        <x:target>Willkommen</x:target>
      </x:trans-unit>
    </x:body>
  </x:file>
</x:xliff>`;
      const entries = parser.extract(xliff);
      expect(entries).toHaveLength(1);
      expect(entries[0]!.key).toBe('msg1');
      expect(entries[0]!.value).toBe('Welcome');
    });

    it('should reconstruct XLIFF v1.2 with namespace-prefixed elements', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<x:xliff version="1.2" xmlns:x="urn:oasis:names:tc:xliff:document:1.2">
  <x:file source-language="en" target-language="de">
    <x:body>
      <x:trans-unit id="msg1">
        <x:source>Welcome</x:source>
        <x:target>Willkommen</x:target>
      </x:trans-unit>
    </x:body>
  </x:file>
</x:xliff>`;
      const entries: TranslatedEntry[] = [
        { key: 'msg1', value: 'Welcome', translation: 'Bienvenue' },
      ];
      const result = parser.reconstruct(xliff, entries);
      expect(result).toContain('<x:target>Bienvenue</x:target>');
      expect(result).toContain('x:trans-unit id="msg1"');
    });
  });

  describe('reconstruct v2.0 full coverage', () => {
    it('should apply translations to v2.0 with existing target', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<xliff xmlns="urn:oasis:names:tc:xliff:document:2.0" version="2.0" srcLang="en" trgLang="fr">
  <file id="f1">
    <unit id="greeting">
      <segment>
        <source>Hello</source>
        <target>Bonjour</target>
      </segment>
    </unit>
  </file>
</xliff>`;
      const entries: TranslatedEntry[] = [
        { key: 'greeting', value: 'Hello', translation: 'Salut' },
      ];
      const result = parser.reconstruct(xliff, entries);
      expect(result).toContain('<target>Salut</target>');
      expect(result).not.toContain('Bonjour');
    });

    it('should insert missing <target> elements in v2.0', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<xliff xmlns="urn:oasis:names:tc:xliff:document:2.0" version="2.0" srcLang="en" trgLang="de">
  <file id="f1">
    <unit id="msg1">
      <segment>
        <source>Hello</source>
      </segment>
    </unit>
  </file>
</xliff>`;
      const entries: TranslatedEntry[] = [
        { key: 'msg1', value: 'Hello', translation: 'Hallo' },
      ];
      const result = parser.reconstruct(xliff, entries);
      expect(result).toContain('<target>Hallo</target>');
      expect(result).toContain('<source>Hello</source>');
    });

    it('should remove deleted units in v2.0', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<xliff xmlns="urn:oasis:names:tc:xliff:document:2.0" version="2.0" srcLang="en" trgLang="de">
  <file id="f1">
    <unit id="kept">
      <segment>
        <source>Keep</source>
        <target>Behalten</target>
      </segment>
    </unit>
    <unit id="removed">
      <segment>
        <source>Remove</source>
        <target>Entfernen</target>
      </segment>
    </unit>
  </file>
</xliff>`;
      const entries: TranslatedEntry[] = [
        { key: 'kept', value: 'Keep', translation: 'Behalten' },
      ];
      const result = parser.reconstruct(xliff, entries);
      expect(result).toContain('unit id="kept"');
      expect(result).not.toContain('unit id="removed"');
      expect(result).not.toContain('Entfernen');
    });
  });

  describe('reconstruct v1.2 missing target insertion', () => {
    it('should insert <target> when missing in v1.2', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2">
  <file source-language="en" target-language="de">
    <body>
      <trans-unit id="msg1">
        <source>Welcome</source>
      </trans-unit>
    </body>
  </file>
</xliff>`;
      const entries: TranslatedEntry[] = [
        { key: 'msg1', value: 'Welcome', translation: 'Willkommen' },
      ];
      const result = parser.reconstruct(xliff, entries);
      expect(result).toContain('<target>Willkommen</target>');
      expect(result).toContain('<source>Welcome</source>');
    });
  });

  describe('reconstruct writing a unit the document has no id for', () => {
    it('should write into an empty <body> in v1.2', () => {
      const xliff = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<xliff version="1.2">',
        '  <file source-language="en" target-language="de" original="x">',
        '    <body>',
        '    </body>',
        '  </file>',
        '</xliff>',
        '',
      ].join('\n');
      const result = parser.reconstruct(xliff, [
        { key: 'msg1', value: 'Welcome', translation: 'Willkommen' },
      ]);

      expect(parser.extract(result).map((e) => e.key)).toEqual(['msg1']);
      expect(result).toContain('      <trans-unit id="msg1">');
      expect(parser.extractTranslations(result).get('msg1')).toBe('Willkommen');
    });

    it('should write into a <file> holding no units in v2.0', () => {
      const xliff = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<xliff version="2.0" srcLang="en" trgLang="de">',
        '  <file id="f1">',
        '  </file>',
        '</xliff>',
        '',
      ].join('\n');
      const result = parser.reconstruct(xliff, [
        { key: 'msg1', value: 'Welcome', translation: 'Willkommen' },
      ]);

      expect(parser.extract(result).map((e) => e.key)).toEqual(['msg1']);
      expect(result).toContain('<segment>');
      expect(parser.extractTranslations(result).get('msg1')).toBe('Willkommen');
    });

    it('should carry the namespace prefix of the unit it is written beside', () => {
      const xliff = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<x:xliff version="1.2" xmlns:x="urn:oasis:names:tc:xliff:document:1.2">',
        '  <x:file source-language="en" target-language="de" original="x">',
        '    <x:body>',
        '      <x:trans-unit id="msg1">',
        '        <x:source>Welcome</x:source>',
        '        <x:target>Willkommen</x:target>',
        '      </x:trans-unit>',
        '    </x:body>',
        '  </x:file>',
        '</x:xliff>',
        '',
      ].join('\n');
      const result = parser.reconstruct(xliff, [
        { key: 'msg1', value: 'Welcome', translation: 'Willkommen' },
        { key: 'msg2', value: 'Bye', translation: 'Tschuess' },
      ]);

      expect(result).toContain('<x:trans-unit id="msg2">');
      expect(result).toContain('<x:target>Tschuess</x:target>');
      expect(result).not.toContain('<trans-unit');
      expect(parser.extract(result).map((e) => e.key)).toEqual([
        'msg1',
        'msg2',
      ]);
    });

    it('should escape XML metacharacters in a written source and target', () => {
      const xliff = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<xliff version="1.2">',
        '  <file source-language="en" target-language="de" original="x">',
        '    <body>',
        '      <trans-unit id="msg1">',
        '        <source>Welcome</source>',
        '      </trans-unit>',
        '    </body>',
        '  </file>',
        '</xliff>',
        '',
      ].join('\n');
      const result = parser.reconstruct(xliff, [
        { key: 'msg1', value: 'Welcome', translation: 'Willkommen' },
        { key: 'msg2', value: 'a < b & c', translation: 'x > y' },
      ]);

      expect(result).toContain('<source>a &lt; b &amp; c</source>');
      expect(result).toContain('<target>x &gt; y</target>');
      const reread = parser.extract(result);
      expect(reread.find((e) => e.key === 'msg2')?.value).toBe('a < b & c');
      expect(parser.extractTranslations(result).get('msg2')).toBe('x > y');
    });

    it('should leave a unit out when the document has no container for it', () => {
      const notXliff = '<?xml version="1.0"?>\n<other/>\n';
      expect(
        parser.reconstruct(notXliff, [
          { key: 'msg1', value: 'Welcome', translation: 'Willkommen' },
        ])
      ).toBe(notXliff);
    });
  });

  describe('reconstruct with $-patterns in translations', () => {
    it('should preserve literal $1 and $& in v1.2 target replacement', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2">
  <file source-language="en" target-language="de">
    <body>
      <trans-unit id="price">
        <source>Price</source>
        <target>Preis</target>
      </trans-unit>
    </body>
  </file>
</xliff>`;
      const entries: TranslatedEntry[] = [
        { key: 'price', value: 'Price', translation: 'Costs $1 and $& more' },
      ];
      const result = parser.reconstruct(xliff, entries);
      expect(result).toContain('<target>Costs $1 and $&amp; more</target>');
    });

    it('should preserve literal $1 and $& in v1.2 when inserting new target', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2">
  <file source-language="en" target-language="de">
    <body>
      <trans-unit id="price">
        <source>Price</source>
      </trans-unit>
    </body>
  </file>
</xliff>`;
      const entries: TranslatedEntry[] = [
        { key: 'price', value: 'Price', translation: 'Pay $1 now $& later' },
      ];
      const result = parser.reconstruct(xliff, entries);
      expect(result).toContain('<target>Pay $1 now $&amp; later</target>');
    });

    it('should preserve literal $1 and $& in v2.0 target replacement', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<xliff xmlns="urn:oasis:names:tc:xliff:document:2.0" version="2.0" srcLang="en" trgLang="de">
  <file id="f1">
    <unit id="price">
      <segment>
        <source>Price</source>
        <target>Preis</target>
      </segment>
    </unit>
  </file>
</xliff>`;
      const entries: TranslatedEntry[] = [
        { key: 'price', value: 'Price', translation: 'Costs $1 and $& more' },
      ];
      const result = parser.reconstruct(xliff, entries);
      expect(result).toContain('<target>Costs $1 and $&amp; more</target>');
    });

    it('should preserve literal $1 and $& in v2.0 when inserting new target', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<xliff xmlns="urn:oasis:names:tc:xliff:document:2.0" version="2.0" srcLang="en" trgLang="de">
  <file id="f1">
    <unit id="price">
      <segment>
        <source>Price</source>
      </segment>
    </unit>
  </file>
</xliff>`;
      const entries: TranslatedEntry[] = [
        { key: 'price', value: 'Price', translation: 'Pay $1 now $& later' },
      ];
      const result = parser.reconstruct(xliff, entries);
      expect(result).toContain('<target>Pay $1 now $&amp; later</target>');
    });
  });

  describe('entity decoding — single-pass + numeric char refs', () => {
    it('decodes decimal numeric character references (&#NN;)', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2"><file source-language="en"><body>
<trans-unit id="price"><source>Price: &#36;10</source></trans-unit>
</body></file></xliff>`;
      const entries = parser.extract(xliff);
      expect(entries).toHaveLength(1);
      expect(entries[0]!.value).toBe('Price: $10');
    });

    it('decodes hex numeric character references (&#xNN;)', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2"><file source-language="en"><body>
<trans-unit id="smile"><source>&#x2665; unicode</source></trans-unit>
</body></file></xliff>`;
      const entries = parser.extract(xliff);
      expect(entries).toHaveLength(1);
      expect(entries[0]!.value).toBe('♥ unicode');
    });

    it('decodes doubly-escaped entities in a single pass (no double-decode)', () => {
      // `&amp;lt;` represents the literal 5-character string "&lt;".
      // A chained-replace decoder would produce "<" instead. Single-pass
      // keeps the intended literal intact.
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2"><file source-language="en"><body>
<trans-unit id="literal"><source>&amp;lt;</source></trans-unit>
</body></file></xliff>`;
      const entries = parser.extract(xliff);
      expect(entries[0]!.value).toBe('&lt;');
    });

    it('leaves unknown named entities verbatim', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2"><file source-language="en"><body>
<trans-unit id="copy"><source>&copy; 2026</source></trans-unit>
</body></file></xliff>`;
      const entries = parser.extract(xliff);
      expect(entries[0]!.value).toBe('&copy; 2026');
    });
  });

  describe('CDATA allowlist', () => {
    it('rejects CDATA inside <source> with ValidationError', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2"><file source-language="en"><body>
<trans-unit id="a"><source><![CDATA[<b>bold</b>]]></source></trans-unit>
</body></file></xliff>`;
      expect(() => parser.extract(xliff)).toThrow(
        /<source> \/ <target> elements containing CDATA/
      );
    });

    it('rejects CDATA inside <target> with ValidationError', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2"><file source-language="en" target-language="de"><body>
<trans-unit id="a"><source>Hello</source><target><![CDATA[<b>Hallo</b>]]></target></trans-unit>
</body></file></xliff>`;
      expect(() => parser.extract(xliff)).toThrow(
        /<source> \/ <target> elements containing CDATA/
      );
    });

    it('accepts CDATA elsewhere (e.g. <note>)', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2"><file source-language="en"><body>
<trans-unit id="a"><note><![CDATA[translator comment with <markup>]]></note><source>Hello</source></trans-unit>
</body></file></xliff>`;
      expect(() => parser.extract(xliff)).not.toThrow();
    });

    it('accepts a <note> CDATA that sits between <source> and <target>', () => {
      const xliff = `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2"><file source-language="en" target-language="de"><body>
<trans-unit id="a"><source>Hello</source><note><![CDATA[see <docs>]]></note><target>Hallo</target></trans-unit>
</body></file></xliff>`;
      expect(() => parser.extract(xliff)).not.toThrow();
      expect(parser.extract(xliff).map((e) => e.key)).toEqual(['a']);
    });
  });

  describe('elements with no closing tag', () => {
    const unclosed = `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2">
  <file source-language="en" target-language="de">
    <body>
      <trans-unit id="greeting">
        <source>Hello</source>
        <target>Hallo</target>
      </trans-unit>
      <trans-unit id="dangling">
        <source>Never closed</source>
    </body>
  </file>
</xliff>`;

    it('should still extract the well-formed units before the dangling tag', () => {
      expect(parser.extract(unclosed).map((e) => e.key)).toEqual(['greeting']);
    });

    it('should leave the dangling unit untouched on reconstruct', () => {
      const result = parser.reconstruct(unclosed, [
        { key: 'greeting', value: 'Hello', translation: 'Guten Tag' },
      ]);
      expect(result).toContain('<target>Guten Tag</target>');
      expect(result).toContain('<trans-unit id="dangling">');
    });
  });

  describe('adversarial input scaling', () => {
    // A file of opening tags that never close: the parser must not rescan the
    // remainder of the input once per opening tag.
    function unclosedOpeners(bytes: number, version: '1.2' | '2.0'): string {
      const head = `<?xml version="1.0" encoding="UTF-8"?>\n<xliff version="${version}">\n<file id="f1"><body>\n`;
      const opener =
        version === '2.0'
          ? '      <unit id="k"><segment><source>v</source>\n'
          : '      <trans-unit id="k"><source>v</source>\n';
      return (
        head + opener.repeat(Math.ceil((bytes - head.length) / opener.length))
      );
    }

    // Timing one run against a fixed limit fails on a slow or busy machine.
    // Instead, compare one run on an input GROWTH times larger with GROWTH runs
    // on the smaller one: both handle the same number of bytes, so the ratio is
    // about 1 for a linear scan and about GROWTH for a quadratic one, whatever
    // the machine's speed. Each side keeps its fastest round, since load only
    // ever adds time.
    const SMALL_BYTES = 16 * 1024;
    const GROWTH = 8;
    const MAX_RATIO = 3;
    const ROUNDS = 5;

    function elapsedNs(fn: () => void): number {
      const start = process.hrtime.bigint();
      fn();
      return Number(process.hrtime.bigint() - start);
    }

    function superlinearRatio(
      build: (bytes: number) => string,
      run: (content: string) => void
    ): number {
      const small = build(SMALL_BYTES);
      const large = build(SMALL_BYTES * GROWTH);
      const runSmall = (): void => {
        for (let i = 0; i < GROWTH; i++) run(small);
      };
      runSmall(); // warm-up, so the first timed round is not paying for JIT

      let bestSmall = Infinity;
      let bestLarge = Infinity;
      for (let round = 0; round < ROUNDS; round++) {
        bestSmall = Math.min(bestSmall, elapsedNs(runSmall));
        bestLarge = Math.min(
          bestLarge,
          elapsedNs(() => run(large))
        );
        if (bestLarge / bestSmall < MAX_RATIO) break;
      }
      return bestLarge / bestSmall;
    }

    it('should extract a v1.2 file of unclosed openers in linear time', () => {
      expect(
        superlinearRatio(
          (bytes) => unclosedOpeners(bytes, '1.2'),
          (content) => parser.extract(content)
        )
      ).toBeLessThan(MAX_RATIO);
    });

    it('should reconstruct a v1.2 file of unclosed openers in linear time', () => {
      expect(
        superlinearRatio(
          (bytes) => unclosedOpeners(bytes, '1.2'),
          (content) =>
            parser.reconstruct(content, [
              { key: 'k', value: 'v', translation: 'w' },
            ])
        )
      ).toBeLessThan(MAX_RATIO);
    });

    it('should extract a v2.0 file of unclosed openers in linear time', () => {
      expect(
        superlinearRatio(
          (bytes) => unclosedOpeners(bytes, '2.0'),
          (content) => parser.extract(content)
        )
      ).toBeLessThan(MAX_RATIO);
    });

    it('should scan a file for CDATA in translatable content in linear time', () => {
      expect(
        superlinearRatio(
          (bytes) =>
            unclosedOpeners(bytes, '1.2') + '<note><![CDATA[x]]></note>\n',
          (content) => parser.extract(content)
        )
      ).toBeLessThan(MAX_RATIO);
    });
  });
});

describe('unit ids containing a quote character', () => {
  // The id scanner excluded BOTH quote characters from the value, so a
  // double-quoted id truncated at its first apostrophe. Two ids differing only
  // after the apostrophe collapsed to one key, and XLIFF is exempt from
  // assertDistinctKeys, so the single fetched translation was written into both
  // units with nothing reported.
  const V12 = `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="1.2">
  <file source-language="en" target-language="es">
    <body>
      <trans-unit id="label.don't">
        <source>Good morning</source>
      </trans-unit>
      <trans-unit id="label.don'x">
        <source>Good evening</source>
      </trans-unit>
    </body>
  </file>
</xliff>`;

  const V2 = `<?xml version="1.0" encoding="UTF-8"?>
<xliff version="2.0" srcLang="en" trgLang="es">
  <file id="f1">
    <unit id="label.don't">
      <segment>
        <source>Good morning</source>
      </segment>
    </unit>
    <unit id="label.don'x">
      <segment>
        <source>Good evening</source>
      </segment>
    </unit>
  </file>
</xliff>`;

  it('keeps an apostrophe in a double-quoted v1.2 trans-unit id', () => {
    const entries = parser.extract(V12);
    expect(entries.map((e) => e.key)).toEqual(["label.don't", "label.don'x"]);
    expect(entries.map((e) => e.value)).toEqual([
      'Good morning',
      'Good evening',
    ]);
  });

  it('keeps an apostrophe in a double-quoted v2.0 unit id', () => {
    const entries = parser.extract(V2);
    expect(entries.map((e) => e.key)).toEqual(["label.don't", "label.don'x"]);
  });

  it('writes each translation into its own unit rather than into both', () => {
    const written = parser.reconstruct(V12, [
      { key: "label.don't", value: 'Good morning', translation: 'Buenos días' },
      {
        key: "label.don'x",
        value: 'Good evening',
        translation: 'Buenas tardes',
      },
    ] as TranslatedEntry[]);

    expect(written).toContain('<target>Buenos días</target>');
    expect(written).toContain('<target>Buenas tardes</target>');
    // Round-trips: re-reading finds both ids and both translations.
    const back = [...parser.extractTranslations(written).entries()];
    expect(back).toEqual([
      ["label.don't", 'Buenos días'],
      ["label.don'x", 'Buenas tardes'],
    ]);
  });

  it('still reads a single-quoted id, and keeps a double quote inside it', () => {
    const singleQuoted = V12.replace(
      `id="label.don't"`,
      `id='label.say"hi'`
    ).replace(`id="label.don'x"`, `id='plain'`);

    const entries = parser.extract(singleQuoted);
    expect(entries.map((e) => e.key)).toEqual(['label.say"hi', 'plain']);
  });

  it('does not swallow a following attribute into the id', () => {
    const withAttrs = V12.replace(
      `id="label.don't"`,
      `id="label.don't" xml:space="preserve"`
    );

    const entries = parser.extract(withAttrs);
    expect(entries.map((e) => e.key)).toEqual(["label.don't", "label.don'x"]);
  });
});

describe('appending a unit whose KEY needs guarding', () => {
  // Both append paths ran assertNoControlChars on the TRANSLATION and then
  // interpolated the key raw into `id="..."`. A control byte in a source key
  // produced a file no XML consumer reads and a live terminal sequence in
  // `git diff`; a quote or ampersand broke the attribute outright.
  const EMPTY_V12 = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<xliff version="1.2">',
    '  <file source-language="en" target-language="es">',
    '    <body>',
    '    </body>',
    '  </file>',
    '</xliff>',
  ].join('\n');

  it('refuses a key carrying a control byte XML cannot represent', () => {
    expect(() =>
      parser.reconstruct(EMPTY_V12, [
        { key: 'bad\x1bkey', value: 'Hello', translation: 'Hola' },
      ] as TranslatedEntry[])
    ).toThrow(/U\+001B|control/i);
  });

  it('escapes a key containing XML markup characters', () => {
    const written = parser.reconstruct(EMPTY_V12, [
      { key: 'a&b<c>"d"', value: 'Hello', translation: 'Hola' },
    ] as TranslatedEntry[]);

    expect(written).toContain('&amp;');
    expect(written).toContain('&quot;');
    expect(written).not.toContain('id="a&b');
    // The key round-trips: the escaped attribute decodes back to the original.
    expect(parser.extract(written).map((e) => e.key)).toEqual(['a&b<c>"d"']);
  });

  it('still appends an ordinary key unescaped', () => {
    const written = parser.reconstruct(EMPTY_V12, [
      { key: 'greeting', value: 'Hello', translation: 'Hola' },
    ] as TranslatedEntry[]);
    expect(written).toContain('<trans-unit id="greeting">');
  });
});

describe('review-state attributes on an element the run rewrites', () => {
  // STATE_ATTR_RE was one unanchored, non-global regex, so it returned the FIRST
  // `state=...` in the attribute string -- including one sitting inside ANOTHER
  // attribute's value. The real review state was then neither read (needsReview
  // missed it) nor rewritten (the decoy was corrupted instead), so a
  // `needs-review-translation` marker stayed attached to freshly machine
  // translated text.
  const withDecoy = (targetAttrs: string): string =>
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<xliff version="1.2">',
      '  <file source-language="en" target-language="es">',
      '    <body>',
      '      <trans-unit id="greeting">',
      '        <source>Hello</source>',
      `        <target${targetAttrs}>Viejo</target>`,
      '      </trans-unit>',
      '    </body>',
      '  </file>',
      '</xliff>',
    ].join('\n');

  const DECOY_ATTRS = ` note="compare state='final' with the old one" state="needs-review-translation"`;

  it('reads the real state, not a state= sequence inside another value', () => {
    const flagged = parser.extractNeedsReview(withDecoy(DECOY_ATTRS));
    expect([...flagged]).toEqual(['greeting']);
  });

  it('rewrites the real state and leaves the decoy value alone', () => {
    const written = parser.reconstruct(withDecoy(DECOY_ATTRS), [
      { key: 'greeting', value: 'Hello', translation: 'Hola' },
    ]);

    expect(written).toContain('state="translated"');
    expect(written).not.toContain('state="needs-review-translation"');
    // The other attribute's value is content, not a marker to rewrite.
    expect(written).toContain(`note="compare state='final' with the old one"`);
  });

  it('does not treat an attribute merely ending in "state" as the state', () => {
    const written = parser.reconstruct(
      withDecoy(' xstate="needs-review-translation" state="new"'),
      [{ key: 'greeting', value: 'Hello', translation: 'Hola' }]
    );
    expect(written).toContain('xstate="needs-review-translation"');
    expect(written).toContain('state="translated"');
  });

  it('withdraws approved="yes" from text this run replaced', () => {
    const written = parser.reconstruct(withDecoy(' approved="yes"'), [
      { key: 'greeting', value: 'Hello', translation: 'Hola' },
    ]);
    expect(written).toContain('approved="no"');
    expect(written).not.toContain('approved="yes"');
  });

  it('drops a state-qualifier that no longer describes the text', () => {
    const written = parser.reconstruct(
      withDecoy(
        ' state="needs-review-translation" state-qualifier="mt-suggestion"'
      ),
      [{ key: 'greeting', value: 'Hello', translation: 'Hola' }]
    );
    expect(written).toContain('state="translated"');
    expect(written).not.toContain('state-qualifier');
  });

  it('leaves every marker alone when the run writes the same text', () => {
    const unchanged = withDecoy(' approved="yes" state="signed-off"');
    const written = parser.reconstruct(unchanged, [
      { key: 'greeting', value: 'Hello', translation: 'Viejo' },
    ]);
    expect(written).toContain('approved="yes"');
    expect(written).toContain('state="signed-off"');
  });
});
