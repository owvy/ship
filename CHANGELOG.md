# Changelog

## [0.10.0](https://github.com/owvy/ship/compare/ship-v0.9.0...ship-v0.10.0) (2026-12-19)


### Features

* envKeys plugin reads deploy keys from environment variables, for CI ([#51](https://github.com/owvy/ship/issues/51)) ([385e96a](https://github.com/owvy/ship/commit/385e96ac201d3769ed42bd2ed27793aae5ad3f40))
* rollback puts an earlier deploy back ([#49](https://github.com/owvy/ship/issues/49)) ([da179c5](https://github.com/owvy/ship/commit/da179c59cfbd4c250a0a75e6b4734a588fa55bd1))

## [0.9.0](https://github.com/owvy/ship/compare/ship-v0.8.0...ship-v0.9.0) (2026-12-18)


### ⚠ BREAKING CHANGES

* deploys are reported by reportTo plugins (slack, githubDeployments, pullRequestComments) ([#46](https://github.com/owvy/ship/issues/46))

### Features

* action needed bullets show before a deploy and in the post ([#37](https://github.com/owvy/ship/issues/37)) ([9993aed](https://github.com/owvy/ship/commit/9993aed80b7c756e6f06a8e256a64ac75991a7cb))
* check a deploy before it goes live with saveAs ([#47](https://github.com/owvy/ship/issues/47)) ([a65f319](https://github.com/owvy/ship/commit/a65f319cc885a6698ec9b3aaeeda9f56eaa54549))
* deploys are reported by reportTo plugins (slack, githubDeployments, pullRequestComments) ([#46](https://github.com/owvy/ship/issues/46)) ([59833a4](https://github.com/owvy/ship/commit/59833a4feb09c942baa03c1c49455ef8a2032feb))
* list pull requests merged with a merge commit ([#48](https://github.com/owvy/ship/issues/48)) ([b8191e1](https://github.com/owvy/ship/commit/b8191e19a6bd51a05beaea5bc332d02b2805d65c))

## [0.8.0](https://github.com/owvy/ship/compare/ship-v0.7.0...ship-v0.8.0) (2026-12-17)


### Features

* code steps in ship.config.ts, and a Prisma migrations step plugin ([#32](https://github.com/owvy/ship/issues/32)) ([8be6f22](https://github.com/owvy/ship/commit/8be6f22dce93374f7cfc42a8c747cd22deccf365))
* onBranch runs a deploy command on another branch at the shipped commit ([#33](https://github.com/owvy/ship/issues/33)) ([65fdc89](https://github.com/owvy/ship/commit/65fdc895d5ec51143a48a7b457a46fe1fb92986e))

## [0.7.0](https://github.com/owvy/ship/compare/ship-v0.6.0...ship-v0.7.0) (2026-12-17)


### Features

* owvy-ship --version, and CI on Node 26 ([#28](https://github.com/owvy/ship/issues/28)) ([eca63e8](https://github.com/owvy/ship/commit/eca63e88f8f45ac419a9b1992b83682d5c4962bb))
* syncKeysOnDeploy picks which keys a deploy writes ([#29](https://github.com/owvy/ship/issues/29)) ([3d6ed9f](https://github.com/owvy/ship/commit/3d6ed9f327f31fa253bb8a15304af5762b808c1c))

## [0.6.0](https://github.com/owvy/ship/compare/ship-v0.5.0...ship-v0.6.0) (2026-12-16)


### Features

* beforeDeploy reads its own environment's keys; Vercel's Blob variables are never unknown ([#26](https://github.com/owvy/ship/issues/26)) ([9dec3f1](https://github.com/owvy/ship/commit/9dec3f191b845e4e298a77102545567f25363ccb))

## [0.5.0](https://github.com/owvy/ship/compare/ship-v0.4.1...ship-v0.5.0) (2026-12-15)


### Features

* deploy writes only the keys changed since Vercel got them ([#22](https://github.com/owvy/ship/issues/22)) ([7aee230](https://github.com/owvy/ship/commit/7aee23026d832d1b2fb0a4921b59beadd9322440))
* owvy-ship without a command shows a menu in a terminal ([#23](https://github.com/owvy/ship/issues/23)) ([b235979](https://github.com/owvy/ship/commit/b23597935862d44b7efd1527aaac9cbf0efdde6d))


### Bug Fixes

* a folder in .vercelignore covers what .gitignore lists inside it ([#24](https://github.com/owvy/ship/issues/24)) ([d71cfd1](https://github.com/owvy/ship/commit/d71cfd16b9ffb4a36190f2cd306cf89834a66aa6))

## [0.4.1](https://github.com/owvy/ship/compare/ship-v0.4.0...ship-v0.4.1) (2026-12-15)


### Bug Fixes

* the changelog check lets the setup pull request add pending/.gitkeep ([#20](https://github.com/owvy/ship/issues/20)) ([6e9db26](https://github.com/owvy/ship/commit/6e9db26d61f080aa7bdc5668dff3bc22f6aea233))

## [0.4.0](https://github.com/owvy/ship/compare/ship-v0.3.0...ship-v0.4.0) (2026-12-15)


### Features

* the Slack token can be a shared key, from any vault ([#17](https://github.com/owvy/ship/issues/17)) ([293cd7b](https://github.com/owvy/ship/commit/293cd7bc0d185791744ec7861e44cd7a03ddcf8c))


### Bug Fixes

* a refused deploy tag no longer stops a live deploy; env pull refuses $ ([#19](https://github.com/owvy/ship/issues/19)) ([73aed51](https://github.com/owvy/ship/commit/73aed5156420d72976e62ec89e6247da1e426873))
* the deploy question names the branch, with the commit on its own line ([#16](https://github.com/owvy/ship/issues/16)) ([674f2ce](https://github.com/owvy/ship/commit/674f2ce0c9075bc60a55a4e62af98d3148a38a13))

## [0.3.0](https://github.com/owvy/ship/compare/ship-v0.2.0...ship-v0.3.0) (2026-12-15)


### ⚠ BREAKING CHANGES

* leaner ship: feature folders, a functional core, a smaller package ([#14](https://github.com/owvy/ship/issues/14))
* a smaller package, a friendlier README, and secrets masked in Actions ([#11](https://github.com/owvy/ship/issues/11))

### Features

* a smaller package, a friendlier README, and secrets masked in Actions ([#11](https://github.com/owvy/ship/issues/11)) ([4ff09ac](https://github.com/owvy/ship/commit/4ff09ac46b04e1505a872d628e88c06b1691a741))
* leaner ship: feature folders, a functional core, a smaller package ([#14](https://github.com/owvy/ship/issues/14)) ([5dc5b55](https://github.com/owvy/ship/commit/5dc5b554b50ddcd7a977bbb4a59789ab9746c81f))
* onePasswordKeys account option, and op's own reason in its errors ([#9](https://github.com/owvy/ship/issues/9)) ([6e93e2f](https://github.com/owvy/ship/commit/6e93e2fab4b2ef4634eb52803b15a6b1e362a97f))

## [0.2.0](https://github.com/owvy/ship/compare/ship-v0.1.0...ship-v0.2.0) (2026-12-14)


### Features

* @owvy/ship release, deploy and keys for apps ([#1](https://github.com/owvy/ship/issues/1)) ([25c2c57](https://github.com/owvy/ship/commit/25c2c575bb71c3058647633b03f371162723816a))
* anyBranch lets an environment deploy from any branch ([#8](https://github.com/owvy/ship/issues/8)) ([fb041a7](https://github.com/owvy/ship/commit/fb041a799ef83b46608869c53056c21f24bd4639))
* env check groups unset keys into required and optional ([#7](https://github.com/owvy/ship/issues/7)) ([744cbc5](https://github.com/owvy/ship/commit/744cbc58144fb616effa725e3e3a456bff788e3b))


### Bug Fixes

* find the packed tarball on disk in the package test ([#6](https://github.com/owvy/ship/issues/6)) ([77d8f8e](https://github.com/owvy/ship/commit/77d8f8e4e03582fc0aa666b7fa5955480e3b94c8))
* let the package test run inside npm publish ([#5](https://github.com/owvy/ship/issues/5)) ([7a53c49](https://github.com/owvy/ship/commit/7a53c49a78e53d75f9c99ed014449808d9355f1d))
