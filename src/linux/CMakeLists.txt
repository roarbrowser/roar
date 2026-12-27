# Included from src/CMakeLists.txt when OS_LINUX (set by CEF's cef_variables.cmake).
# Layout follows CEF's cefsimple: the Roar executable beside libcef.so and CEF's resources.

list(APPEND ROAR_SRCS linux/main.cc linux/platform.cc)

SET_CEF_TARGET_OUT_DIR()
include_directories(${CMAKE_CURRENT_SOURCE_DIR})
set(ROAR_RES "${CMAKE_SOURCE_DIR}/resources")

# library.cc reads other browsers' history databases; sqlite3 comes from the system package
# (libsqlite3-dev) or any CMake package, as on Windows.
find_package(SQLite3 REQUIRED)

ADD_LOGICAL_TARGET("libcef_lib" "${CEF_LIB_DEBUG}" "${CEF_LIB_RELEASE}")

add_executable(${CEF_TARGET} ${ROAR_SRCS})
SET_EXECUTABLE_TARGET_PROPERTIES(${CEF_TARGET})
# CEF's build RPATH starts with `.` (the working directory), and libcef's asset-path override
# (resource_util.cc OverrideAssetPath, dladdr of libcef.so) points DIR_ASSETS at whichever
# libcef.so the loader picked: from a service started in /, that is the CEF build tree, whose
# Release/ has no icudtl.dat. $ORIGIN pins the executable's own directory, where COPY_FILES
# puts libcef.so, icudtl.dat and the .pak files together.
set_target_properties(${CEF_TARGET} PROPERTIES BUILD_RPATH "$ORIGIN" INSTALL_RPATH "$ORIGIN")
add_dependencies(${CEF_TARGET} libcef_dll_wrapper)
# Update Chromium runs scripts/update-cef.sh from this checkout; releases don't carry the build machine's path.
if(ROAR_RELEASE)
  target_compile_definitions(${CEF_TARGET} PRIVATE ROAR_SOURCE_DIR="")
else()
  target_compile_definitions(${CEF_TARGET} PRIVATE ROAR_SOURCE_DIR="${CMAKE_SOURCE_DIR}")
endif()
# The version Send Diagnostics reports, read from the Mac Info.plist so every platform ships
# the same numbers (as the Windows port does).
file(READ "${ROAR_RES}/Info.plist.in" _plist)
string(REGEX MATCH "CFBundleShortVersionString</key><string>([^<]+)" _ "${_plist}")
target_compile_definitions(${CEF_TARGET} PRIVATE ROAR_VERSION="${CMAKE_MATCH_1}")
# X11 for the window plumbing and clipboard (src/linux/platform.cc), crypto for the extension
# id hash (UnpackedExtensionId), sqlite3 for library.cc.
target_link_libraries(${CEF_TARGET} libcef_lib libcef_dll_wrapper ${CEF_STANDARD_LIBS} SQLite::SQLite3 X11 crypto)
set_target_properties(${CEF_TARGET} PROPERTIES OUTPUT_NAME "Roar")

# CEF runtime next to the executable, then Roar's own resources (platform::ResourcePath is the
# exe dir). scripts/build-linux.sh installs the roar-mcp wrapper beside it the same way.
COPY_FILES("${CEF_TARGET}" "${CEF_BINARY_FILES}" "${CEF_BINARY_DIR}" "${CEF_TARGET_OUT_DIR}")
COPY_FILES("${CEF_TARGET}" "${CEF_RESOURCE_FILES}" "${CEF_RESOURCE_DIR}" "${CEF_TARGET_OUT_DIR}")
add_custom_command(TARGET ${CEF_TARGET} POST_BUILD
  COMMAND ${CMAKE_COMMAND} -E copy_directory "${ROAR_RES}/ui" "${CEF_TARGET_OUT_DIR}/ui"
  VERBATIM)