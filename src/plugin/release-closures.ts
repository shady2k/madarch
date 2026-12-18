/**
 * The closures a madarch release carries (decision 0035, item 4): the hashes
 * of the plugin folders that ship inside the binary, as the release build
 * computed them. A closure whose hash stands here runs without further
 * approval; any other waits for a person to approve its hash, and until then
 * runs only as validation (the conformance kit), publishing nothing.
 *
 * The list is code, not a file beside the binary: whatever build compiles this
 * module compiles the plugin folders it carries, and the hashes are computed from
 * those texts (`src/plugin/bundled.ts`), so a plugin folder swapped on disk never
 * changes what the binary trusts.
 */
import { bundledClosureHashes } from './bundled.js';

/**
 * Exact closure hashes carried by superseded builds (decision 0035, item 4).
 *
 * Trust is checked only after the installed sources, dependencies and bundled SDK produce the hash in the product lock.
 * A protocol upgrade changes the SDK inside the closure. Merge the updated release sources and lock together, as described
 * in decision 0046. Product edits and third-party plugins require approval for the resulting closure hash.
 */
export const SUPERSEDED_CLOSURE_HASHES: readonly string[] = [
  // Git and disk from the release before the minimatch dependency was introduced.
  'd9a1b37567f611251318898e368fcfe42100d56c6625ecb11526bcc22ab005cf',
  'e89de81a46c43afa7146e756ceda02a6fce0987fdff6972b20938933fb82e59e',
  // Disk before ALX-1937 dropped its product-repository exception, hashed with the SDK of that build.
  'fde70f874b509762b552177fac6ba18e2a23ea05d4be8d291b961ea37cc25e9d',
  // Disk as seeded by 917462379.
  '7abee31058fbdc0b901dd1470fb9332169bee33dd4f7442fe64527362944955f',
  // Glossary as seeded by 917462379.
  '4dbc8bb019c0139d5cf36bed22ba7b3abddcb6e8fb33879fc6a1430d976503fe',
  // The one MiB Glossary build used for the previous benchmark.
  '73318377b4ccd70a6c21da84e0d7dc4f1d97ced60f0ffc7dd7ae0d3dc409302d',
  // Glossary with the first output-budget refinement (a33bc9fb5).
  '6b374befdfda36d7b2a2a473d86d0e5f2643e69316bd72d4991313af0f27ee0c',
  // Git as seeded by 917462379, before caching parsed blob reads.
  '81105057989f09f45dbd98b5e846962354382419129d386a0fca50ad519c7586',
  // Git shipped in the previous private build 6227b0a9ef; only its exact closure is trusted.
  'c8b70599deda8820046428c0276ad6278376598748363e456d0f4098c883a1fa',
  // Disk before madarch-47vw.28 moved files exceeding the group bound onto their own Git tree row.
  'a8c3232721381f80e1012019f854cd35123c325f48328756b441eada99a62ecb',
  // The seven bundled plugin closures carried by the bun 1.4.2 build (ALX-4470).
  '4fe4a7d008333c9cb0fb99e820859005e1355e1dfc767442019a01594d669641',
  '942b7405cc27a8e00941d409896332e5692200868c99ed8eb2c9d41bd312f2e9',
  '541a719fc5d9c9002244748f52ecaf1c095bf4e159b57789a84d35726ba341b8',
  'b400010c3032534cb50cf18046259bab3e9b5d7cbd2a7a75af3f2bce4bb19263',
  '3ae7b25deb8b38bde5eaa4eba97eb9bd2eb3069fcfa3a6d421fdfc6f6c90a824',
  'a4188d08fdce6ba813177bd0dd71195799b151b2af4ed026ef528154000efc7a',
  'e3a54f7bcb0e9b2f35dc41faf29c3303fd0588bf01652b6bd4a0f3b8624a59f8',
  // Bundled closures before ALX-4528/ALX-4529 disk snapshot and SDK rebinding fixes.
  '9f7a8335d24516f57d4d866981bfe238a4795c78a1364390fe54bd0c84582e7e',
  '899f43feab26b59641ed01b16539434c77bbefd3a93fcb06c0b1bacb2d5c26a4',
  'c2c83adb9e7debae39c60322504d20c5f9e012ef5ce8dbc67d727a5662b712d5',
  '472ea9376e11f70d13234318cdf9175fad8a1a7b1e8d127d9d89283c8ed753e5',
  '0f75461812d10dc20a638705aa9d12d3fe86a2b69bec32fa3b00d8cf7bc5d4e8',
  '7640084f4c7356e16652865e18e9bd93db001fef7f92b5b5baf3c7d01646b453',
  '10e9aa29ccf12732462f10eb071e3df03c491f3e3a8036b420fe7a49f154ba15',
];

/** Every closure this release trusts: its own, and the closures of the release it supersedes. */
export const RELEASE_CLOSURE_HASHES: readonly string[] = [...bundledClosureHashes(), ...SUPERSEDED_CLOSURE_HASHES];
