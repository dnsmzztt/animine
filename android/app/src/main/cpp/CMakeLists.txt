cmake_minimum_required(VERSION 3.10)
project(animine)

set(LIBNODE ${CMAKE_SOURCE_DIR}/../../../libnode)

add_library(native-lib SHARED native-lib.cpp)
target_include_directories(native-lib PRIVATE ${LIBNODE}/include/node)

add_library(libnode SHARED IMPORTED)
set_target_properties(libnode PROPERTIES IMPORTED_LOCATION ${LIBNODE}/bin/${ANDROID_ABI}/libnode.so)

find_library(log-lib log)
# Pagine di memoria da 16 KB (Android 15 e successivi su alcuni dispositivi).
target_link_options(native-lib PRIVATE "-Wl,-z,max-page-size=16384")
target_link_libraries(native-lib libnode ${log-lib})
