/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
'use strict';
Object.defineProperty(exports, "__esModule", { value: true });
const vfs = require("vinyl-fs");
const path = require("path");
const es = require("event-stream");
const fs = require("fs");
const files = [
    '.build/langpacks/**/*.vsix', // langpacks
    '.build/extensions/**/*.vsix', // external extensions
    '.build/win32-x64/**/*.{exe,zip}', // windows x64 binaries
    '.build/win32-arm64/**/*.{exe,zip}', // windows arm64 binaries
    '.build/linux/sha256hashes.txt', // linux hashes
    '.build/linux/deb/amd64/deb/*.deb', // linux debs
    '.build/linux/rpm/x86_64/*.rpm', // linux rpms
    '.build/linux/server/*', // linux server
    '.build/linux/archive/*', // linux archive
    '.build/docker/*', // docker images
    '.build/darwin/*', // darwin binaries
    '.build/version.json' // version information
];
async function main() {
    return new Promise((resolve, reject) => {
        const stream = vfs.src(files, { base: '.build', allowEmpty: true })
            .pipe(es.through(file => {
            const filePath = path.join(process.env.BUILD_ARTIFACTSTAGINGDIRECTORY, 
            //Preserve intermediate directories after .build folder
            file.path.substr(path.resolve('.build').length + 1));
            fs.mkdirSync(path.dirname(filePath), { recursive: true });
            fs.renameSync(file.path, filePath);
        }));
        stream.on('end', () => resolve());
        stream.on('error', e => reject(e));
    });
}
main().catch(err => {
    console.error(err);
    process.exit(1);
});
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiY29weUFydGlmYWN0cy5qcyIsInNvdXJjZVJvb3QiOiIiLCJzb3VyY2VzIjpbImNvcHlBcnRpZmFjdHMudHMiXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6IkFBQUE7OztnR0FHZ0c7QUFFaEcsWUFBWSxDQUFDOztBQUViLGdDQUFnQztBQUNoQyw2QkFBNkI7QUFDN0IsbUNBQW1DO0FBQ25DLHlCQUF5QjtBQUV6QixNQUFNLEtBQUssR0FBRztJQUNiLDRCQUE0QixFQUFFLFlBQVk7SUFDMUMsNkJBQTZCLEVBQUUsc0JBQXNCO0lBQ3JELGlDQUFpQyxFQUFFLHVCQUF1QjtJQUMxRCxtQ0FBbUMsRUFBRSx5QkFBeUI7SUFDOUQsK0JBQStCLEVBQUUsZUFBZTtJQUNoRCxrQ0FBa0MsRUFBRSxhQUFhO0lBQ2pELCtCQUErQixFQUFFLGFBQWE7SUFDOUMsdUJBQXVCLEVBQUUsZUFBZTtJQUN4Qyx3QkFBd0IsRUFBRSxnQkFBZ0I7SUFDMUMsaUJBQWlCLEVBQUUsZ0JBQWdCO0lBQ25DLGlCQUFpQixFQUFFLGtCQUFrQjtJQUNyQyxxQkFBcUIsQ0FBQyxzQkFBc0I7Q0FDNUMsQ0FBQztBQUVGLEtBQUssVUFBVSxJQUFJO0lBQ2xCLE9BQU8sSUFBSSxPQUFPLENBQU8sQ0FBQyxPQUFPLEVBQUUsTUFBTSxFQUFFLEVBQUU7UUFDNUMsTUFBTSxNQUFNLEdBQUcsR0FBRyxDQUFDLEdBQUcsQ0FBQyxLQUFLLEVBQUUsRUFBRSxJQUFJLEVBQUUsUUFBUSxFQUFFLFVBQVUsRUFBRSxJQUFJLEVBQUUsQ0FBQzthQUNqRSxJQUFJLENBQUMsRUFBRSxDQUFDLE9BQU8sQ0FBQyxJQUFJLENBQUMsRUFBRTtZQUN2QixNQUFNLFFBQVEsR0FBRyxJQUFJLENBQUMsSUFBSSxDQUFDLE9BQU8sQ0FBQyxHQUFHLENBQUMsOEJBQStCO1lBQ3JFLHVEQUF1RDtZQUN2RCxJQUFJLENBQUMsSUFBSSxDQUFDLE1BQU0sQ0FBQyxJQUFJLENBQUMsT0FBTyxDQUFDLFFBQVEsQ0FBQyxDQUFDLE1BQU0sR0FBRyxDQUFDLENBQUMsQ0FBQyxDQUFDO1lBQ3RELEVBQUUsQ0FBQyxTQUFTLENBQUMsSUFBSSxDQUFDLE9BQU8sQ0FBQyxRQUFRLENBQUMsRUFBRSxFQUFFLFNBQVMsRUFBRSxJQUFJLEVBQUUsQ0FBQyxDQUFDO1lBQzFELEVBQUUsQ0FBQyxVQUFVLENBQUMsSUFBSSxDQUFDLElBQUksRUFBRSxRQUFRLENBQUMsQ0FBQztRQUNwQyxDQUFDLENBQUMsQ0FBQyxDQUFDO1FBRUwsTUFBTSxDQUFDLEVBQUUsQ0FBQyxLQUFLLEVBQUUsR0FBRyxFQUFFLENBQUMsT0FBTyxFQUFFLENBQUMsQ0FBQztRQUNsQyxNQUFNLENBQUMsRUFBRSxDQUFDLE9BQU8sRUFBRSxDQUFDLENBQUMsRUFBRSxDQUFDLE1BQU0sQ0FBQyxDQUFDLENBQUMsQ0FBQyxDQUFDO0lBQ3BDLENBQUMsQ0FBQyxDQUFDO0FBQ0osQ0FBQztBQUVELElBQUksRUFBRSxDQUFDLEtBQUssQ0FBQyxHQUFHLENBQUMsRUFBRTtJQUNsQixPQUFPLENBQUMsS0FBSyxDQUFDLEdBQUcsQ0FBQyxDQUFDO0lBQ25CLE9BQU8sQ0FBQyxJQUFJLENBQUMsQ0FBQyxDQUFDLENBQUM7QUFDakIsQ0FBQyxDQUFDLENBQUMifQ==