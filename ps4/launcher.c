#include <stdio.h>
#include <string.h>
#include <unistd.h>

#include <orbis/SysUtil.h>
#include <orbis/UserService.h>

extern int sceSystemServiceLaunchWebBrowser(const char *uri, void *reserved);

static int valid_address(const char *address) {
    unsigned a, b, c, d, port;
    char token[37];
    char canonical[100];

    if (sscanf(address, "http://%3u.%3u.%3u.%3u:%5u/%36[0123456789abcdef]/",
               &a, &b, &c, &d, &port, token) != 6 ||
        a > 255 || b > 255 || c > 255 || d > 255 ||
        port == 0 || port > 65535 || strlen(token) != 36) {
        return 0;
    }

    if (!(a == 10 || (a == 192 && b == 168) ||
          (a == 172 && b >= 16 && b <= 31) || (a == 169 && b == 254))) {
        return 0;
    }

    snprintf(canonical, sizeof canonical, "http://%u.%u.%u.%u:%u/%s/",
             a, b, c, d, port, token);
    return strcmp(address, canonical) == 0;
}

int main(void) {
    const char *paths[] = { "/mnt/usb0/orbis-shelf.url", "/mnt/usb1/orbis-shelf.url" };
    char address[128];

    for (size_t port = 0; port < sizeof paths / sizeof paths[0]; port++) {
        FILE *config = fopen(paths[port], "r");
        if (!config) continue;
        char *line = fgets(address, sizeof address, config);
        fclose(config);
        if (!line) continue;
        address[strcspn(address, "\r\n")] = '\0';
        if (!valid_address(address)) continue;

        sceUserServiceInitialize(NULL);
        const int result = sceSystemServiceLaunchWebBrowser(address, NULL);
        if (result < 0) {
            sceSysUtilSendSystemNotificationWithText(0,
                "Orbis Shelf: Open the companion LAN address in Internet Browser.");
            sleep(2);
            return 1;
        }
        sleep(3);
        return 0;
    }

    sceSysUtilSendSystemNotificationWithText(0,
        "Orbis Shelf: Copy orbis-shelf.url to the root of a USB drive.");
    sleep(2);
    return 1;
}
