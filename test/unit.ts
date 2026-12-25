import * as assert from 'assert'
import { fixedHref, validateServices } from '../src/api'
import { Service } from '../src/type'

// fixedHref: relative links resolve against their own origin
assert.strictEqual(fixedHref('/thu/x.jpg', 'www'), 'https://iqdb.org/thu/x.jpg')
assert.strictEqual(fixedHref('/thu/x.jpg', '3d'), 'https://3d.iqdb.org/thu/x.jpg')
assert.strictEqual(fixedHref('//danbooru.donmai.us/posts/1', 'www'), 'https://danbooru.donmai.us/posts/1')
assert.strictEqual(fixedHref('https://example.com/a?b=c&d=e', 'www'), 'https://example.com/a?b=c&d=e')

// fixedHref: missing attributes and dangerous schemes do not crash / pass
assert.strictEqual(fixedHref(undefined, 'www'), '')
assert.strictEqual(fixedHref('', '3d'), '')
assert.strictEqual(fixedHref('javascript:alert(1)', 'www'), '')
assert.strictEqual(fixedHref('data:text/html,<script>1</script>', 'www'), '')

// validateServices: own-origin selection passes
validateServices('www', [Service.Danbooru, Service.Zerochan])
validateServices('3d', [Service.ThreeDBooru])
validateServices('www', undefined) // undefined = iqdb defaults, allowed

// validateServices: cross-origin, unknown and empty selections throw
assert.throws(() => validateServices('www', [Service.ThreeDBooru]), /Invalid service/)
assert.throws(() => validateServices('3d', [Service.Danbooru]), /Invalid service/)
assert.throws(() => validateServices('www', ['Nope' as Service]), /Invalid service/)
assert.throws(() => validateServices('www', []), /No services selected/)

console.log('unit tests passed')
